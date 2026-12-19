import {
  buildParentTempMap,
  computeRestoreAssignments,
  dedupeSavedGroup,
  capSavedGroups,
  untitledGroupLabel,
  matchPinnedTabs,
  createRestoreMatcher,
  buildClosedEntries,
  takeFromClosed,
  wouldCreateCycle,
  reconcileSplits,
  normalizeSplitPairs,
  splitRows,
} from './lib/tree-logic.mjs';

// Set to true to enable verbose per-event logging during development.
const DEBUG = false;
const log = (...args) => { if (DEBUG) console.log(...args); };

// Global state (in-memory)
const tabTree = new Map();
const groupMap = new Map(); // Store Chrome Tab Groups
let isInitializing = false;
let initializationPromise = null;
const eventQueue = [];

// After a browser restart every tab has a new id, so the saved nesting is matched to the
// restored tabs by URL instead, as each one arrives (see matchRestoredTab).
const RESTORE_MATCH_MS = 60000;
let restoreMatcher = null;
let restoreMatchUntil = 0;

// --- Saved Groups (v1.2.0) ---
const SAVED_GROUPS_LIMIT = 50;
// Continuously-refreshed mirror of each live group's tabs + intra-group tree edges.
// Persisted so it survives service-worker termination (see refreshGroupSnapshot).
const snapshotDebounceTimers = new Map(); // groupId -> timeout id

// Serializes read-modify-write of saved-groups storage keys (storage.local get→set isn't atomic).
let savedGroupsChain = Promise.resolve();
function savedGroupsWrite(fn) {
  const run = savedGroupsChain.then(fn, fn);
  savedGroupsChain = run.catch(() => {});
  return run;
}

// Initialize immediately on load (handles Service Worker wakeups)
initializationPromise = initializeTree();

// Allow opening the side panel by clicking the extension icon
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((error) => console.error('Error setting panel behavior:', error));

// Opens the panel (or keeps it open, unlike the Alt+C toggle) with the cursor in search.
// Chrome only gives keyboard focus to a newly opened panel, and not always even then: when the
// panel doesn't get it, it shows its search box on the page (or as the toolbar popup on pages
// extensions can't touch) instead; tabId is for that.
// sidePanel.open only counts as a user gesture if it runs before anything is awaited.
chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'search-tabs' || !tab) return;
  // For a panel this opens: it isn't listening yet when the message below is sent.
  chrome.storage.session.set({ pendingSearch: { windowId: tab.windowId, tabId: tab.id, at: Date.now() } });
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  notifySidepanel('FOCUS_SEARCH', { windowId: tab.windowId, tabId: tab.id });
});

async function initializeTree() {
  log('Initializing Tree...');
  DEBUG && console.time('Init:Total');
  if (isInitializing) return initializationPromise;
  isInitializing = true;
  eventQueue.length = 0; // Clear queue

  try {
    // Queries in parallel
    DEBUG && console.time('Init:Query');
    const [tabs, groups] = await Promise.all([
      chrome.tabs.query({}),
      chrome.tabGroups.query({})
    ]);
    DEBUG && console.timeEnd('Init:Query');

    // Populate Group Map
    groupMap.clear();
    groups.forEach(g => groupMap.set(g.id, g));


    // Sort tabs by window and index to ensure logical processing order
    tabs.sort((a, b) => {
      if (a.windowId !== b.windowId) return a.windowId - b.windowId;
      return a.index - b.index;
    });

    DEBUG && console.time('Init:Storage');
    const stored = await chrome.storage.local.get('tabTree');
    DEBUG && console.timeEnd('Init:Storage');
    const storedTree = stored.tabTree || {};

    // storage.session is empty only in a new browser session (or after an extension reload,
    // when ids still match and little is left to pair), not when the worker wakes up.
    const { treeSessionSeen } = await chrome.storage.session.get('treeSessionSeen');
    if (!treeSessionSeen) {
      chrome.storage.session.set({ treeSessionSeen: true });
      splitsFoundOnce = true;
      const openIds = new Set(tabs.map(t => t.id));
      const closed = Object.values(storedTree).filter(n => !openIds.has(n.tabId));
      if (closed.length > 0) {
        restoreMatcher = createRestoreMatcher(closed);
        restoreMatchUntil = Date.now() + RESTORE_MATCH_MS;
      }
    }
    const restoreLinks = [];

    // Clear and rebuild to ensure we never have stale memory state
    tabTree.clear();

    // Iterate sorted tabs to build tree
    // PASS 1: Create Nodes (Restore state if available)
    DEBUG && console.time('Init:Pass1');
    for (let i = 0; i < tabs.length; i++) {
      const tab = tabs[i];
      let parentId = null;
      let title = tab.title;
      let restored;

      // Try to recover state from storage
      if (storedTree[tab.id]) {
        // We persist valid parentId from storage to preserve structure
        // But we must validity check it later (or let the 2nd pass handle it)
        parentId = storedTree[tab.id].parentId;
      } else if ((restored = matchRestoredTab(tab))) {
        // Linked after pass 2, once every node exists.
        restoreLinks.push(...restored);
      } else {
        // Fallback for new/unknown tabs active during startup
        // Optimization: Use sorted order to pass potential previous sibling
        const prevSiblingCandidate = (i > 0 && tabs[i - 1].windowId === tab.windowId) ? tabTree.get(tabs[i - 1].id) : null;
        parentId = determineParentId(tab, tabTree, prevSiblingCandidate);
      }

      tabTree.set(tab.id, {
        tabId: tab.id,
        windowId: tab.windowId,
        index: tab.index,
        openerTabId: tab.openerTabId,
        parentId: parentId, // Set provisionally
        children: [],       // Will populate in Pass 2
        title: title,
        url: tab.url,
        favIconUrl: tab.favIconUrl,
        active: tab.active,
        groupId: tab.groupId, // Storing Group ID
        audible: tab.audible || false, // Track audio playing state
        muted: tab.mutedInfo?.muted || false, // Track muted state
        pinned: tab.pinned || false,
        splitViewId: tab.splitViewId ?? -1,
        splitPartner: storedTree[tab.id]?.splitPartner,
        endedSplit: storedTree[tab.id]?.endedSplit,
        level: 0
      });
    }
    DEBUG && console.timeEnd('Init:Pass1');

    // PASS 2: Link Children (Robust against index order mismatch)
    tabTree.forEach(node => {
      // Validate Parent
      if (node.parentId && tabTree.has(node.parentId)) {
        const parent = tabTree.get(node.parentId);
        parent.children.push(node.tabId);
      } else {
        // If parent doesn't exist (closed?), it becomes a root
        node.parentId = null;
        node.level = 0;
      }
    });
    restoreLinks.forEach(({ tabId, parentId }) => linkTreeEdge(tabId, parentId));
    if (restoreLinks.length > 0) saveTree();

    // Final cleanup: Ensure no stale entries made it through
    await cleanupStaleTabsFromTree();

    // Warm the saved-groups mirror for every existing group after a SW wake,
    // so their tabs+tree edges are persisted before any future removal.
    groups.forEach(g => refreshGroupSnapshot(g.id));
  } finally {
    // Drain via shift (not a fixed-length loop + length=0) so events that arrive
    // *during* replay are processed too, not discarded. The loop exits only when the
    // queue is empty, and there's no await before isInitializing is cleared, so no
    // listener can enqueue an event that then gets dropped.
    if (eventQueue.length > 0) log('Replaying buffered events:', eventQueue.length);
    while (eventQueue.length > 0) {
      await handleBufferedEvent(eventQueue.shift());
    }
    DEBUG && console.timeEnd('Init:Total');
    isInitializing = false;
    splitWrite(() => runSplitReconcile());
  }
}

function determineParentId(tab, currentTree, prevNodeOverride = null) {
  log('--- determineParentId DEBUG ---');
  log('Tab ID:', tab.id, '| Opener Tab ID:', tab.openerTabId, '| Type:', typeof tab.openerTabId);
  log('Group ID:', tab.groupId, '| Type:', typeof tab.groupId);
  
  if (!currentTree) {
    log('DECISION: null (no currentTree)');
    return null;
  }

  const url = tab.url || '';
  const pendingUrl = tab.pendingUrl || '';
  const openerTabId = tab.openerTabId;
  
  log('URL:', tab.url, '| Pending URL:', tab.pendingUrl);
  
  // PRIORITY 0: Tab belongs to a group - NEVER nest it (HIGHEST PRIORITY)
  // Groups take precedence over parent-child relationships
  // This handles restored saved groups that have openerTabId set
  if (tab.groupId !== undefined && tab.groupId !== null && tab.groupId > -1) {
    log('DECISION: null (tab belongs to group', tab.groupId, '- groups take precedence over nesting)');
    return null;
  }

  // Pinned tabs live in the sidepanel's strip, not the tree, so they can be neither
  // child nor parent — nesting under one hides the child behind a node never drawn.
  if (tab.pinned) {
    log('DECISION: null (tab is pinned - lives in the pinned strip, never nested)');
    return null;
  }
  if (openerTabId && currentTree.has(openerTabId) && currentTree.get(openerTabId).pinned) {
    log('DECISION: null (opener', openerTabId, 'is pinned - cannot be a tree parent)');
    return null;
  }

  // PRIORITY 1: Explicit New Tab Check
  // User explicitly opened a new tab (Ctrl+T / Cmd+T) - should ALWAYS be root
  // Chrome sets pendingUrl to 'chrome://newtab/' for explicit new tab actions
  if (url === 'chrome://newtab/' || pendingUrl === 'chrome://newtab/' ||
      url === 'about:blank' || pendingUrl === 'about:blank') {
    log('DECISION: null (explicit new tab - chrome://newtab/ or about:blank)');
    return null;
  }

  // PRIORITY 2: Check opener (for links with empty URLs)
  // Tabs opened from links have openerTabId but empty URL/pendingUrl during onCreated
  // This catches links before URL loads
  if (openerTabId && currentTree.has(openerTabId)) {
    log('DECISION:', openerTabId, '(opener exists - link clicked)');
    return openerTabId;
  }

  // PRIORITY 3: Fallback for truly empty tabs without opener
  // If we reach here with empty URLs and no opener, treat as root
  if (url === '' && pendingUrl === '') {
    log('DECISION: null (empty URLs, no valid opener)');
    return null;
  }

  let prevNode = prevNodeOverride;
  log('prevNodeOverride provided?', !!prevNodeOverride);

  // If prevNode not provided, try to find it in currentTree (O(N) lookup but acceptable for init)
  if (!prevNode) {
    for (const [id, node] of currentTree) {
      if (node.windowId === tab.windowId && node.index === tab.index - 1) {
        prevNode = node;
        break;
      }
    }
    log('prevNode found via iteration?', !!prevNode, prevNode ? `(tabId: ${prevNode.tabId})` : '');
  }

  // PRIORITY 4: Advanced logic with prevNode patterns
  if (prevNode) {
    log('prevNode info - tabId:', prevNode.tabId, '| openerTabId:', prevNode.openerTabId, '| parentId:', prevNode.parentId);
    
    // Case 2: Prev node IS the opener -> Nest under it
    if (openerTabId && prevNode.tabId === openerTabId) {
      log('DECISION:', prevNode.tabId, '(prevNode IS the opener)');
      return prevNode.tabId;
    }
    // Case 3: Prev node SHARES the same opener -> Sibling (same parent)
    if (openerTabId && prevNode.openerTabId === openerTabId) {
      log('DECISION:', prevNode.parentId, '(sibling - shares same opener)');
      return prevNode.parentId;
    }
    log('DECISION: null (prevNode exists but no matching condition)');
  } else {
    log('DECISION: null (no prevNode, no valid opener)');
  }

  return null;
}

// Parent links from the saved tree for a tab Chrome restored after a restart, or null.
// Tabs opened from a link aren't restored ones and keep the parent they were opened from.
// Until the time limit, a tab seen again (init and its queued onCreated) gets its links
// again: onTabCreated rebuilds the node, children included.
function matchRestoredTab(tab) {
  if (!restoreMatcher) return null;
  if (Date.now() > restoreMatchUntil) {
    restoreMatcher = null;
    return null;
  }
  if (tab.pinned || tab.openerTabId) return null;
  return restoreMatcher.match(tab);
}

async function handleBufferedEvent(event) {
  // Dispatch buffered events to appropriate handler functions
  switch (event.type) {
    case 'created': onTabCreated(event.data); break;
    case 'removed': onTabRemoved(event.data.tabId, event.data.isWindowClosing); break;
    case 'updated': onTabUpdated(event.data.tabId, event.data.changeInfo, event.data.tab); break;
    case 'activated': onTabActivated(event.data); break;
    case 'attached': onTabAttached(event.data.tabId, event.data.attachInfo); break;
    case 'detached': onTabDetached(event.data.tabId, event.data.detachInfo); break;
    case 'replaced': onTabReplaced(event.data.addedTabId, event.data.removedTabId); break;
    case 'groupCreated': onGroupUpsert(event.data, 'GROUP_CREATED'); break;
    case 'groupUpdated': onGroupUpsert(event.data, 'GROUP_UPDATED'); break;
  }
}

async function cleanupStaleTabsFromTree() {
  try {
    // Get all currently open tabs
    const currentTabs = await chrome.tabs.query({});
    const validTabIds = new Set(currentTabs.map(t => t.id));
    
    // Track if we removed anything
    let removedCount = 0;
    
    // Remove any tab entries that don't exist in Chrome anymore
    for (const [tabId, node] of tabTree.entries()) {
      if (!validTabIds.has(tabId)) {
        log('Removing stale tab from tree:', tabId, node.title);
        
        // Remove from parent's children array if it has a parent
        if (node.parentId && tabTree.has(node.parentId)) {
          const parent = tabTree.get(node.parentId);
          parent.children = parent.children.filter(id => id !== tabId);
        }
        
        // Re-parent children to the grandparent (matching onTabRemoved), not root,
        // so a stale middle tab doesn't collapse a whole nesting level.
        if (node.children && node.children.length > 0) {
          node.children.forEach(childId => {
            const child = tabTree.get(childId);
            if (child) {
              child.parentId = node.parentId;
              if (node.parentId) {
                const grandparent = tabTree.get(node.parentId);
                if (grandparent) grandparent.children.push(childId);
              }
            }
          });
        }

        tabTree.delete(tabId);
        removedCount++;
      }
    }
    
    // Only save if we actually removed something
    if (removedCount > 0) {
      log(`Cleaned up ${removedCount} stale tab(s) from tree`);
      saveTree();
    }
    return currentTabs;
  } catch (error) {
    console.error('Error during stale tab cleanup:', error);
  }
}

// --- Saved Groups: snapshot mirror, capture, restore ---

// Refresh the persisted mirror for a single group (debounced per group).
// Reads the group's tabs + their tree edges NOW, so that when the group is later
// removed (possibly after the SW slept) we still have the data in storage.
function refreshGroupSnapshot(groupId) {
  if (groupId === undefined || groupId === null || groupId < 0) return;
  if (snapshotDebounceTimers.has(groupId)) {
    clearTimeout(snapshotDebounceTimers.get(groupId));
  }
  snapshotDebounceTimers.set(groupId, setTimeout(() => {
    snapshotDebounceTimers.delete(groupId);
    doRefreshGroupSnapshot(groupId);
  }, 300));
}

async function doRefreshGroupSnapshot(groupId) {
  try {
    const [tabs, group] = await Promise.all([
      chrome.tabs.query({ groupId }),
      chrome.tabGroups.get(groupId).catch(() => groupMap.get(groupId)),
    ]);
    if (!group || !tabs || tabs.length === 0) return;

    // Preserve Chrome's tab order within the group
    tabs.sort((a, b) => a.index - b.index);
    const snapTabs = buildParentTempMap(
      tabs.map(t => ({ id: t.id, title: t.title, url: t.url })),
      tabTree
    );

    await savedGroupsWrite(async () => {
      const { liveGroupSnapshots = {} } = await chrome.storage.local.get('liveGroupSnapshots');
      liveGroupSnapshots[groupId] = {
        name: group.title || '',
        color: group.color,
        windowId: group.windowId,
        updated: Date.now(),
        tabs: snapTabs,
      };
      await chrome.storage.local.set({ liveGroupSnapshots });
    });
  } catch (e) {
    console.error('refreshGroupSnapshot failed for', groupId, e);
  }
}

// Move a group's live snapshot into the persisted savedGroups list (on removal).
async function saveGroupSnapshot(groupId) {
  try {
    let didSave = false;
    await savedGroupsWrite(async () => {
      const { liveGroupSnapshots = {}, savedGroups = [] } =
        await chrome.storage.local.get(['liveGroupSnapshots', 'savedGroups']);

      const live = liveGroupSnapshots[groupId];
      if (!live || !live.tabs || live.tabs.length === 0) return; // nothing worth saving

      const now = Date.now();
      const snap = {
        id: `${now}-${groupId}`,
        name: live.name,
        color: live.color,
        created: now,
        lastUsed: now,
        tabs: live.tabs.map(t => ({ title: t.title, url: t.url, tempId: t.tempId, parentTempId: t.parentTempId })),
      };

      let saved = dedupeSavedGroup(savedGroups, snap);
      saved = capSavedGroups(saved, SAVED_GROUPS_LIMIT);

      delete liveGroupSnapshots[groupId];
      await chrome.storage.local.set({ savedGroups: saved, liveGroupSnapshots });
      didSave = true;
    });
    if (didSave) notifySidepanel('SAVED_GROUPS_UPDATED', {});
  } catch (e) {
    console.error('saveGroupSnapshot failed for', groupId, e);
  }
}

// Restore a saved group: reopen tabs, group them, then re-apply the captured tree edges.
async function restoreSavedGroup(savedGroupId) {
  const { savedGroups = [] } = await chrome.storage.local.get('savedGroups');
  const entry = savedGroups.find(g => g.id === savedGroupId);
  if (!entry) return;

  const tempIdToNewTabId = new Map();
  const createdIds = [];
  for (const t of entry.tabs) {
    try {
      const created = await chrome.tabs.create({ url: t.url, active: false });
      tempIdToNewTabId.set(t.tempId, created.id);
      createdIds.push(created.id);
    } catch (e) {
      console.error('restore: failed to open', t.url, e);
    }
  }
  if (createdIds.length === 0) return;

  const groupId = await chrome.tabs.group({ tabIds: createdIds });
  await chrome.tabGroups.update(groupId, { title: entry.name, color: entry.color });

  // Eagerly set groupId so onTabUpdated's same-group check sees a consistent state
  createdIds.forEach(id => { const n = tabTree.get(id); if (n) n.groupId = groupId; });
  applyTreeEdges(computeRestoreAssignments(entry.tabs, tempIdToNewTabId));

  // Bump lastUsed under the lock to avoid clobbering concurrent changes
  await savedGroupsWrite(async () => {
    const { savedGroups: current = [] } = await chrome.storage.local.get('savedGroups');
    const target = current.find(g => g.id === savedGroupId);
    if (target) {
      target.lastUsed = Date.now();
      await chrome.storage.local.set({ savedGroups: current });
    }
  });

  saveTree();
  notifySidepanel('TAB_MOVED', {});
  notifySidepanel('SAVED_GROUPS_UPDATED', {});
}

// Re-establish parentId/children edges in tabTree from a list of {tabId, parentId}.
function applyTreeEdges(assignments) {
  assignments.forEach(({ tabId, parentId }) => linkTreeEdge(tabId, parentId));
  saveTree();
}

function linkTreeEdge(tabId, parentId) {
  const node = tabTree.get(tabId);
  if (!node) return;

  if (node.parentId != null && tabTree.has(node.parentId)) {
    const old = tabTree.get(node.parentId);
    old.children = old.children.filter(id => id !== tabId);
  }

  node.parentId = parentId;
  if (parentId != null && tabTree.has(parentId)) {
    const parent = tabTree.get(parentId);
    if (!parent.children.includes(tabId)) parent.children.push(tabId);
  }
}

// --- Split view ---
// A pair is recorded on its anchor (splitPartner) and every decision re-reads Chrome's live
// tabs, so the result doesn't depend on which events this worker saw before it slept.

// Chrome reports a split as ended just before it reports one of its tabs closed.
const SPLIT_HANDOFF_MS = 1000;
// Set by the first initializeTree of a browser session: pairs seen then were restored or
// already open, not just made.
let splitsFoundOnce = false;
let splitChain = Promise.resolve();
function splitWrite(fn) {
  const run = splitChain.then(fn, fn);
  splitChain = run.catch(() => {});
  return run;
}

async function runSplitReconcile(liveTabs) {
  if (typeof chrome.tabs.createSplit !== 'function') return;
  const tabs = liveTabs ?? await chrome.tabs.query({});
  const { splitsSeeded } = await chrome.storage.local.get('splitsSeeded');
  // A pair with no record is new unless it was already there when split support arrived,
  // when this browser session started, or while Chrome is still restoring tabs.
  const formNew = !!splitsSeeded && !splitsFoundOnce && Date.now() > restoreMatchUntil;
  splitsFoundOnce = false;
  if (!splitsSeeded) chrome.storage.local.set({ splitsSeeded: true });

  tabs.forEach(tab => {
    const node = tabTree.get(tab.id);
    if (node) node.splitViewId = tab.splitViewId ?? -1;
  });
  const currentTabIds = new Set(tabs.filter(t => t.active).map(t => t.id));
  const { drop, add, edges } = reconcileSplits(tabTree, tabs, { formNew, currentTabIds });
  if (drop.length === 0 && add.length === 0) return;

  const now = Date.now();
  drop.forEach(anchorId => {
    const anchor = tabTree.get(anchorId);
    anchor.endedSplit = { partnerId: anchor.splitPartner, at: now };
    delete anchor.splitPartner;
  });
  add.forEach(({ anchorId, partnerId }) => { tabTree.get(anchorId).splitPartner = partnerId; });
  applyTreeEdges(edges);
  notifySidepanel('TAB_MOVED', {});
}

// Splits two existing tabs from the panel; the anchor keeps its place and the joining tab's
// own children move to that tab's old parent, as when a split is made in Chrome. On failure
// everything is put back, so the panel never shows a half-made split.
async function splitTabs(anchorId, joinId) {
  const [anchor, join] = await Promise.all([anchorId, joinId].map(id => chrome.tabs.get(id).catch(() => null)));
  const anchorNode = tabTree.get(anchorId);
  const joinNode = tabTree.get(joinId);
  if (!anchor || !join || !anchorNode || !joinNode || anchor.windowId !== join.windowId ||
      anchor.pinned || join.pinned || anchor.groupId !== join.groupId ||
      anchor.splitViewId > -1 || join.splitViewId > -1) {
    return { ok: false };
  }
  const before = { index: join.index, groupId: join.groupId, parentId: joinNode.parentId ?? null };
  const children = [...tabTree.values()].filter(n => n.parentId === joinId).map(n => n.tabId);
  try {
    if (Math.abs(join.index - anchor.index) !== 1) {
      // Chrome takes the tab out before inserting it, so from the left the anchor's index is
      // already the slot after it.
      await chrome.tabs.move(joinId, { index: join.index < anchor.index ? anchor.index : anchor.index + 1 });
      if ((await chrome.tabs.get(joinId)).groupId !== anchor.groupId) {
        if (anchor.groupId > -1) await chrome.tabs.group({ groupId: anchor.groupId, tabIds: joinId });
        else await chrome.tabs.ungroup(joinId);
        if ((await chrome.tabs.get(joinId)).groupId !== anchor.groupId) throw new Error('group changed');
      }
    }
    await chrome.tabs.createSplit([anchorId, joinId]);
  } catch {
    await chrome.tabs.move(joinId, { index: before.index }).catch(() => {});
    const now = await chrome.tabs.get(joinId).catch(() => null);
    if (now && now.groupId !== before.groupId) {
      if (before.groupId > -1) await chrome.tabs.group({ groupId: before.groupId, tabIds: joinId }).catch(() => {});
      else await chrome.tabs.ungroup(joinId).catch(() => {});
    }
    linkTreeEdge(joinId, before.parentId);
    saveTree();
    notifySidepanel('TAB_MOVED', {});
    return { ok: false };
  }
  anchorNode.splitPartner = joinId;
  children.forEach(childId => linkTreeEdge(childId, before.parentId));
  saveTree();
  await chrome.tabs.update(anchorId, { active: true });
  notifySidepanel('TAB_MOVED', {});
  return { ok: true };
}

async function separateSplit(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!(tab?.splitViewId > -1)) return { ok: false };
  return chrome.tabs.unsplit(tab.splitViewId).then(() => ({ ok: true }), () => ({ ok: false }));
}

// --- Recently closed ---
// Kept by the extension itself: Chrome's own list (chrome.sessions) would add a "Read your
// browsing history" install warning. One entry per closed tree, see buildClosedEntries.

const RECENTLY_CLOSED_LIMIT = 25;
// Removals this close together came from one action (closing a branch, several tabs, a window).
const CLOSED_BATCH_MS = 300;
const NOT_WORTH_REOPENING = new Set(['', 'about:blank', 'chrome://newtab/', 'chrome://new-tab-page/']);
let closedBatch = [];
let closedBatchTimer = null;
let closedChain = Promise.resolve();
function closedWrite(fn) {
  const run = closedChain.then(fn, fn);
  closedChain = run.catch(() => {});
  return run;
}
// Tab ids are reused after a browser restart, so an entry only trusts its old ids (to find the
// parent to reopen under) within the browser session it was closed in.
const closedSession = chrome.storage.session.get('closedSession').then(async ({ closedSession: id }) => {
  if (id) return id;
  const fresh = crypto.randomUUID();
  await chrome.storage.session.set({ closedSession: fresh });
  return fresh;
});

// Called before onTabRemoved unlinks the node, while its parent and children are still known.
function recordClosedTab(node) {
  if (node.pinned || NOT_WORTH_REOPENING.has(node.url || '')) return;
  // The group a tab left a moment ago is the one it closed in.
  const leftGroupId = node.leftGroup && Date.now() - node.leftGroup.at < 1000 ? node.leftGroup.id : -1;
  closedBatch.push({
    tabId: node.tabId, parentId: node.parentId ?? null, childrenIds: [...node.children],
    groupId: node.groupId > -1 ? node.groupId : leftGroupId,
    title: node.title, url: node.url, favIconUrl: node.favIconUrl,
  });
  clearTimeout(closedBatchTimer);
  closedBatchTimer = setTimeout(flushClosedBatch, CLOSED_BATCH_MS);
}

async function flushClosedBatch() {
  const batch = closedBatch;
  closedBatch = [];
  // No window left means Chrome is quitting (or the last window closed): those tabs are
  // what a restart brings back, not something to reopen.
  if ((await chrome.windows.getAll({ windowTypes: ['normal'] })).length === 0) return;
  // A tab whose group is gone closed with its group, and Saved groups already keeps that.
  const goneGroups = new Set();
  for (const groupId of new Set(batch.map(r => r.groupId).filter(id => id > -1))) {
    if (!(await chrome.tabGroups.get(groupId).catch(() => null))) goneGroups.add(groupId);
  }
  const records = batch.filter(r => !goneGroups.has(r.groupId));
  if (records.length === 0) return;
  const session = await closedSession;
  const entries = buildClosedEntries(records).map(e => ({ ...e, id: crypto.randomUUID(), session }));
  await closedWrite(async () => {
    const { recentlyClosed = [] } = await chrome.storage.local.get('recentlyClosed');
    await chrome.storage.local.set({ recentlyClosed: [...entries, ...recentlyClosed].slice(0, RECENTLY_CLOSED_LIMIT) });
  });
  notifySidepanel('RECENTLY_CLOSED_UPDATED', {});
}

// The tab now standing in for an old tab id: the one it was reopened as, or itself if it is
// still open in the session it was recorded in.
async function liveTabFor(oldTabId, session) {
  if (oldTabId == null) return null;
  const { reopenedTabIds = {} } = await chrome.storage.session.get('reopenedTabIds');
  const ids = [reopenedTabIds[`${session}:${oldTabId}`]];
  if (session === await closedSession) ids.push(oldTabId);
  for (const id of ids) {
    const tab = id == null ? null : await chrome.tabs.get(id).catch(() => null);
    if (tab) return tab;
  }
  return null;
}

// Opens a closed tab and everything under it, nested as it was. The onCreated event of a
// created tab doesn't carry its opener, so each tab is linked to its parent here, once its node
// is in the tree; onTabCreated keeps a parent that is already set.
async function openClosedTree(root, windowId, openerTabId, session) {
  const opened = {};
  const open = async (node, parentId, active) => {
    const tab = await chrome.tabs.create({ windowId, url: node.url, active, ...(parentId != null && { openerTabId: parentId }) });
    opened[`${session}:${node.tabId}`] = tab.id;
    if (parentId != null) {
      for (let i = 0; i < 40 && !tabTree.has(tab.id); i++) await new Promise(resolve => setTimeout(resolve, 25));
      linkTreeEdge(tab.id, parentId);
    }
    for (const child of node.children) await open(child, tab.id, false);
  };
  await open(root, openerTabId, true);
  const { reopenedTabIds = {} } = await chrome.storage.session.get('reopenedTabIds');
  await chrome.storage.session.set({ reopenedTabIds: { ...reopenedTabIds, ...opened } });
  saveTree();
  notifySidepanel('TAB_MOVED', {});
}

// Reopens one entry, or one tab of a branch (path), in the panel's window: back under the
// parent it was closed from when that tab is open there, otherwise at the top level.
async function reopenClosed(entryId, path, windowId) {
  let taken = null;
  let parentTabId = null;
  let session = null;
  await closedWrite(async () => {
    const { recentlyClosed = [] } = await chrome.storage.local.get('recentlyClosed');
    const result = takeFromClosed(recentlyClosed, entryId, path);
    if (!result) return;
    session = recentlyClosed.find(e => e.id === entryId).session;
    ({ taken, parentTabId } = result);
    await chrome.storage.local.set({ recentlyClosed: result.entries });
  });
  if (!taken) return;
  const parent = await liveTabFor(parentTabId, session);
  const opener = parent && parent.windowId === windowId && !parent.pinned ? parent.id : null;
  try {
    await openClosedTree(taken, windowId, opener, session);
  } finally {
    notifySidepanel('RECENTLY_CLOSED_UPDATED', {});
  }
}

// --- Persistent Pins ---
// Every normal window carries a copy of every pin. A pin keeps the URL it was pinned at:
// closing a copy reopens it there, a browser restart sends every copy back to it, and
// unpinning any copy removes the pin everywhere.

const PIN_SETTLE_MS = 1500;
const PIN_SETTLE_CAP_MS = 10000;
const PIN_REOPEN_LIMIT = 3;
const PIN_REOPEN_WINDOW_MS = 10000;

let pinsEnabled = true; // "Keep pinned tabs" setting; assumed on until loadPins reads it
let persistentPins = []; // [{ id, url }] in strip order
// Tab ids only last one browser session, so this is kept in storage.session. Finding it
// missing on load means a browser restart, an extension update, or a re-enable.
const pinCopies = new Map(); // tabId -> { pinId, windowId }
// Pinned by the user, as opposed to tabs that appeared already pinned (restored copies).
const userPinnedTabIds = new Set();
const closingWindowIds = new Set();
const pinReopenTimes = new Map(); // `${pinId}:${windowId}` -> recent reopen timestamps
let matchPinsByPosition = false;
let resetPinsToPinnedUrl = false;
let lastTabCreatedAt = Date.now();
let pinReconcileQueued = false;
let pinReconcileRunning = false;
let pinSettleNeeded = false;

const pinsReady = loadPins();

async function loadPins() {
  const [{ persistentPins: stored, persistentPinsEnabled }, { pinCopies: storedCopies }] =
    await Promise.all([
      chrome.storage.local.get(['persistentPins', 'persistentPinsEnabled']),
      chrome.storage.session.get('pinCopies'),
    ]);
  pinsEnabled = persistentPinsEnabled !== false;
  persistentPins = stored || [];
  if (storedCopies) {
    Object.entries(storedCopies).forEach(([tabId, copy]) => pinCopies.set(Number(tabId), copy));
    return;
  }
  // Never by position while seeding from existing pinned tabs: that would merge unrelated
  // pinned tabs from different windows into one pin.
  matchPinsByPosition = stored !== undefined;
  schedulePinReconcile(true);
}

function savePins() {
  return Promise.all([
    chrome.storage.local.set({ persistentPins }),
    chrome.storage.session.set({ pinCopies: Object.fromEntries(pinCopies) }),
  ]);
}

const tabUrl = tab => tab.url || tab.pendingUrl || '';

// Each pass rebuilds from live Chrome state, so passes are serialized and any number of
// events arriving mid-pass collapse into one more pass.
function schedulePinReconcile(settle = false) {
  if (!pinsEnabled) return;
  if (settle) pinSettleNeeded = true;
  pinReconcileQueued = true;
  if (!pinReconcileRunning) runPinReconcile();
}

async function runPinReconcile() {
  pinReconcileRunning = true;
  try {
    // loadPins decides whether the first pass must settle; an event that woke the worker
    // must not start that pass before the decision is made.
    await pinsReady;
    while (pinReconcileQueued) {
      if (pinSettleNeeded) {
        await waitForTabCreationToSettle();
        pinSettleNeeded = false;
      }
      pinReconcileQueued = false;
      await reconcilePins().catch(e => console.error('reconcilePins failed:', e));
    }
  } finally {
    pinReconcileRunning = false;
  }
}

// Chrome never signals that session restore (or a reopened window) is done, so wait for a
// lull in tab creation. Reconciling mid-restore opens copies Chrome is about to restore.
async function waitForTabCreationToSettle() {
  const deadline = Date.now() + PIN_SETTLE_CAP_MS;
  let quietFor;
  while ((quietFor = Date.now() - lastTabCreatedAt) < PIN_SETTLE_MS && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, PIN_SETTLE_MS - quietFor));
  }
}

// Caps a close/reopen fight with a page or another extension that keeps closing a pin.
function mayReopenPin(pinId, windowId) {
  const key = `${pinId}:${windowId}`;
  const now = Date.now();
  const recent = (pinReopenTimes.get(key) || []).filter(t => now - t < PIN_REOPEN_WINDOW_MS);
  if (recent.length >= PIN_REOPEN_LIMIT) return false;
  pinReopenTimes.set(key, [...recent, now]);
  return true;
}

async function reconcilePins() {
  // Re-checked here, not just in schedulePinReconcile: a pass queued before loadPins
  // resolved, or before the setting was switched off, must not act on a stale answer.
  if (!pinsEnabled) return;
  const windows = (await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }))
    .filter(w => !w.incognito && !closingWindowIds.has(w.id));
  const liveTabs = new Map(windows.flatMap(w => w.tabs.map(t => [t.id, t])));
  const toClose = new Set();

  const unpinnedIds = new Set();
  for (const [tabId, copy] of pinCopies) {
    const tab = liveTabs.get(tabId);
    if (tab && tab.pinned) {
      copy.windowId = tab.windowId;
      continue;
    }
    pinCopies.delete(tabId);
    // Chrome unpins a tab that moves to another window; only unpinning in place removes
    // the pin, a moved copy just becomes a normal tab and its old window gets a new one.
    if (tab && tab.windowId === copy.windowId) unpinnedIds.add(copy.pinId);
  }
  if (unpinnedIds.size > 0) {
    persistentPins = persistentPins.filter(p => !unpinnedIds.has(p.id));
    for (const [tabId, { pinId }] of pinCopies) {
      if (unpinnedIds.has(pinId)) {
        pinCopies.delete(tabId);
        toClose.add(tabId);
      }
    }
  }

  for (const w of windows) {
    const pinnedTabs = w.tabs.filter(t => t.pinned && !toClose.has(t.id));
    const unknown = pinnedTabs.filter(t => !pinCopies.has(t.id));
    const { matches, unmatched } = matchPinnedTabs(
      unknown.filter(t => !userPinnedTabIds.has(t.id)).map(t => ({ id: t.id, url: tabUrl(t) })),
      persistentPins,
      {
        presentPinIds: new Set(pinnedTabs.map(t => pinCopies.get(t.id)?.pinId).filter(Boolean)),
        byPosition: matchPinsByPosition,
      }
    );
    matches.forEach(({ tabId, pinId }) => pinCopies.set(tabId, { pinId, windowId: w.id }));
    const adopt = new Set(unmatched);
    unknown.filter(t => adopt.has(t.id) || userPinnedTabIds.has(t.id)).forEach(t => {
      const pin = { id: crypto.randomUUID(), url: tabUrl(t) };
      persistentPins.push(pin);
      pinCopies.set(t.id, { pinId: pin.id, windowId: w.id });
    });
    pinnedTabs.forEach(t => userPinnedTabIds.delete(t.id));
  }
  matchPinsByPosition = false;

  for (const w of windows) {
    const copiesByPin = new Map();
    w.tabs.filter(t => pinCopies.has(t.id)).forEach(t => {
      const { pinId } = pinCopies.get(t.id);
      copiesByPin.set(pinId, [...(copiesByPin.get(pinId) || []), t]);
    });
    for (const copies of copiesByPin.values()) {
      if (copies.length < 2) continue;
      // The active or newest copy is the one the user just restored or dragged in.
      const keep = copies.find(t => t.active) || copies.reduce((a, b) => (b.id > a.id ? b : a));
      copies.filter(t => t !== keep).forEach(t => {
        pinCopies.delete(t.id);
        toClose.add(t.id);
      });
    }
  }

  if (resetPinsToPinnedUrl) {
    resetPinsToPinnedUrl = false;
    const pinById = new Map(persistentPins.map(p => [p.id, p]));
    for (const [tabId, { pinId }] of pinCopies) {
      const pin = pinById.get(pinId);
      if (pin && tabUrl(liveTabs.get(tabId)) !== pin.url) {
        chrome.tabs.update(tabId, { url: pin.url }).catch(() => {});
      }
    }
  }

  await Promise.all([...toClose].map(id => chrome.tabs.remove(id).catch(() => {})));

  for (const w of windows) {
    const present = new Set(w.tabs.map(t => pinCopies.get(t.id)?.pinId));
    for (const [index, pin] of persistentPins.entries()) {
      if (present.has(pin.id) || closingWindowIds.has(w.id) || !mayReopenPin(pin.id, w.id)) continue;
      try {
        const tab = await chrome.tabs.create({ windowId: w.id, url: pin.url, pinned: true, index, active: false });
        pinCopies.set(tab.id, { pinId: pin.id, windowId: w.id });
      } catch (e) {
        // Expected while the user is dragging a tab; the drop's onAttached retries.
        log('Could not reopen pin', pin.url, e);
      }
    }
  }

  await savePins();
}

// Every window has every pin, so they share one order: when a pin is dragged to a new place (in
// Chrome's tab strip or the panel's), the saved order becomes that window's order and the other
// windows' pins are moved into it, left to right. Each of those moves puts a pin where the saved
// order already has it, so when it comes back through onMoved it is skipped: no loop.
async function syncPinOrder(tabId, windowId, toIndex) {
  await pinsReady;
  if (!pinsEnabled) return;
  const copy = pinCopies.get(tabId);
  if (!copy || persistentPins[toIndex]?.id === copy.pinId) return;

  const order = (await chrome.tabs.query({ windowId, pinned: true }))
    .map(t => pinCopies.get(t.id)?.pinId).filter(Boolean);
  const rank = new Map(order.map((id, i) => [id, i]));
  // Pins with no copy in this window keep their place after the ones that have one.
  const key = (pin, i) => (rank.has(pin.id) ? rank.get(pin.id) : order.length + i);
  persistentPins = persistentPins.map((pin, i) => [pin, key(pin, i)]).sort((a, b) => a[1] - b[1]).map(([pin]) => pin);
  savePins();

  const otherWindows = new Set([...pinCopies.values()].map(c => c.windowId).filter(id => id !== windowId));
  for (const otherWindow of otherWindows) {
    for (const [index, pin] of persistentPins.entries()) {
      const copyId = [...pinCopies].find(([, c]) => c.pinId === pin.id && c.windowId === otherWindow)?.[0];
      const tab = copyId == null ? null : await chrome.tabs.get(copyId).catch(() => null);
      // Any move ends a split, and pinned splits are left to Chrome.
      if (tab && tab.pinned && !(tab.splitViewId > -1) && tab.index !== index) await chrome.tabs.move(copyId, { index }).catch(() => {});
    }
  }
}

async function resetPinnedTab(tabId) {
  await pinsReady;
  const pin = persistentPins.find(p => p.id === pinCopies.get(tabId)?.pinId);
  if (pin) await chrome.tabs.update(tabId, { url: pin.url });
}

// Both directions drop the saved pins: whichever state we enter, the pins are re-seeded
// from whatever is actually pinned at the time, so a stale list can't resurrect a pin the
// user removed while the feature was off. Open tabs are left alone — turning the setting
// off must not close anything.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !changes.persistentPinsEnabled) return;
  // A toggle can wake the worker, racing this listener with loadPins' own reads; without
  // the await, loadPins can finish second and restore the state cleared here.
  await pinsReady;
  pinsEnabled = changes.persistentPinsEnabled.newValue !== false;
  persistentPins = [];
  pinCopies.clear();
  if (pinsEnabled) schedulePinReconcile();
  else savePins();
});

chrome.runtime.onStartup.addListener(() => {
  resetPinsToPinnedUrl = true;
  schedulePinReconcile(true);
});

chrome.windows.onCreated.addListener(win => {
  if (win.type !== 'normal' || win.incognito) return;
  lastTabCreatedAt = Date.now();
  schedulePinReconcile(true);
});

chrome.windows.onRemoved.addListener(windowId => closingWindowIds.delete(windowId));

chrome.tabs.onCreated.addListener(tab => {
  lastTabCreatedAt = Date.now();
  if (tab.pinned) schedulePinReconcile();
});

chrome.tabs.onRemoved.addListener(async (tabId, { windowId, isWindowClosing }) => {
  // Closing a window is not closing its pins: every other window already has them, and
  // reopening into a window that is shutting down (or Chrome quitting) would be wrong.
  if (isWindowClosing) {
    closingWindowIds.add(windowId);
    return;
  }
  await pinsReady;
  if (pinCopies.has(tabId)) schedulePinReconcile();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.pinned === undefined) return;
  if (changeInfo.pinned) userPinnedTabIds.add(tabId);
  schedulePinReconcile();
});

chrome.tabs.onAttached.addListener(() => schedulePinReconcile());

// --- Event Listeners with Buffering ---

chrome.tabs.onCreated.addListener(tab => {
  if (isInitializing) { eventQueue.push({ type: 'created', data: tab }); return; }
  onTabCreated(tab);
});

chrome.tabs.onRemoved.addListener((tabId, { isWindowClosing }) => {
  if (isInitializing) { eventQueue.push({ type: 'removed', data: { tabId, isWindowClosing } }); return; }
  onTabRemoved(tabId, isWindowClosing);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (isInitializing) { eventQueue.push({ type: 'updated', data: { tabId, changeInfo, tab } }); return; }
  onTabUpdated(tabId, changeInfo, tab);
});

chrome.tabs.onActivated.addListener(activeInfo => {
  if (isInitializing) { eventQueue.push({ type: 'activated', data: activeInfo }); return; }
  onTabActivated(activeInfo);
});

chrome.tabs.onAttached.addListener((tabId, attachInfo) => {
  if (isInitializing) { eventQueue.push({ type: 'attached', data: { tabId, attachInfo } }); return; }
  onTabAttached(tabId, attachInfo);
});

chrome.tabs.onDetached.addListener((tabId, detachInfo) => {
  if (isInitializing) { eventQueue.push({ type: 'detached', data: { tabId, detachInfo } }); return; }
  onTabDetached(tabId, detachInfo);
});

chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  if (isInitializing) { eventQueue.push({ type: 'replaced', data: { addedTabId, removedTabId } }); return; }
  onTabReplaced(addedTabId, removedTabId);
});

chrome.tabs.onMoved.addListener((tabId, { windowId, toIndex }) => {
  notifySidepanel('TAB_MOVED', {});
  syncPinOrder(tabId, windowId, toIndex);
});

// --- Group Listeners ---
// onCreated/onUpdated are init-buffered: a group event arriving during init's awaits
// would otherwise be clobbered by groupMap.clear(), dropping the group until a later
// event. onRemoved is deliberately NOT buffered (see note below).
chrome.tabGroups.onCreated.addListener(group => {
  if (isInitializing) { eventQueue.push({ type: 'groupCreated', data: group }); return; }
  onGroupUpsert(group, 'GROUP_CREATED');
});

chrome.tabGroups.onUpdated.addListener(group => {
  if (isInitializing) { eventQueue.push({ type: 'groupUpdated', data: group }); return; }
  onGroupUpsert(group, 'GROUP_UPDATED');
});

function onGroupUpsert(group, notifyType) {
  groupMap.set(group.id, group);
  refreshGroupSnapshot(group.id);
  notifySidepanel(notifyType, { group });
}

// onRemoved is intentionally NOT init-buffered: the persisted liveGroupSnapshots
// mirror means a removal during init still has its data in storage, so
// saveGroupSnapshot works regardless of timing.
// Chrome may pass either a groupId (older) or a group object (newer); normalize.
chrome.tabGroups.onRemoved.addListener(groupOrId => {
  const groupId = typeof groupOrId === 'object' ? groupOrId.id : groupOrId;
  groupMap.delete(groupId);
  saveGroupSnapshot(groupId);
  notifySidepanel('GROUP_REMOVED', { groupId });
});


// --- Handler Logic ---

async function onTabCreated(tab) {
  log('=== TAB CREATED DEBUG ===');
  log('Tab ID:', tab.id);
  log('Opener Tab ID:', tab.openerTabId, '| Type:', typeof tab.openerTabId);
  log('Group ID:', tab.groupId, '| Type:', typeof tab.groupId);
  log('Index:', tab.index);
  log('URL:', tab.url);
  log('Pending URL:', tab.pendingUrl);
  log('Window ID:', tab.windowId);
  log('Tree size at creation:', tabTree.size);

  // STEP 1: Add tab to tree IMMEDIATELY (synchronously)
  // This prevents race conditions with onTabUpdated events
  tabTree.set(tab.id, {
    tabId: tab.id,
    windowId: tab.windowId,
    index: tab.index,
    openerTabId: tab.openerTabId,
    parentId: null, // Will be determined below
    children: [],
    title: tab.title || 'New Tab',
    url: tab.url || '',
    favIconUrl: tab.favIconUrl || '',
    active: tab.active,
    groupId: tab.groupId, // Initial groupId from Chrome
    audible: tab.audible || false, // Track audio playing state
    muted: tab.mutedInfo?.muted || false, // Track muted state
    pinned: tab.pinned || false,
    splitViewId: tab.splitViewId ?? -1,
    level: 0
  });
  log('✅ Tab added to tabTree synchronously');

  // STEP 2: Do async operations to determine parentId
  let prevNode = null;
  if (tab.index > 0) {
    try {
      const result = await chrome.tabs.query({ windowId: tab.windowId, index: tab.index - 1 });
      if (result && result.length > 0 && tabTree.has(result[0].id)) {
        prevNode = tabTree.get(result[0].id);
      }
    } catch (e) { console.error('Error finding prev tab:', e); }
  }

  let parentId = determineParentId(tab, tabTree, prevNode);
  log('Determined parentId:', parentId);

  // STEP 3: CRITICAL - Check if groupId changed while we were doing async operations
  // If onTabUpdated fired with a groupId change, respect that and clear parent
  const currentNode = tabTree.get(tab.id);
  // A parent set while this awaited (a reopened closed branch) is known, not guessed. A tab
  // that joined a split meanwhile was placed by the split reconcile, top level included.
  if (currentNode.parentId != null || currentNode.splitViewId > -1) parentId = currentNode.parentId;
  if (currentNode.groupId > -1 && !(currentNode.splitViewId > -1)) {
    log(`🎯 Tab ${tab.id} is in group ${currentNode.groupId}, clearing parentId`);
    parentId = null; // Groups take precedence over nesting
  }

  // STEP 4: Update parentId and link parent-child relationship
  currentNode.parentId = parentId;
  
  if (parentId) {
    const parent = tabTree.get(parentId);
    if (parent) {
      if (!parent.children.includes(tab.id)) {
        parent.children.push(tab.id);
        log(`🔗 Linked tab ${tab.id} as child of ${parentId}`);
      }
    }
  }

  const restoreLinks = matchRestoredTab(tab);
  if (restoreLinks) restoreLinks.forEach(({ tabId, parentId }) => linkTreeEdge(tabId, parentId));

  log('Final state - parentId:', currentNode.parentId, '| groupId:', currentNode.groupId);
  log('=== END TAB CREATED DEBUG ===');

  saveTree();
  if (currentNode.groupId > -1) refreshGroupSnapshot(currentNode.groupId);
  notifySidepanel('TAB_CREATED', { tab });
}

function onTabRemoved(tabId, isWindowClosing = false) {
  const node = tabTree.get(tabId);
  const affectedGroupId = node ? node.groupId : -1;
  if (node) {
    recordClosedTab(node);
    if (node.parentId) {
      const parent = tabTree.get(node.parentId);
      if (parent) {
        parent.children = parent.children.filter(id => Number(id) !== Number(tabId));
      }
    }
    // Re-parent children to the grand-parent (or root); a split's anchor hands them to its
    // partner instead. Chrome ends the split just before the close, so the record may
    // already be gone and only endedSplit is left.
    const heirId = node.splitPartner ??
      (node.endedSplit && Date.now() - node.endedSplit.at < SPLIT_HANDOFF_MS ? node.endedSplit.partnerId : null);
    const newParentId = heirId != null && tabTree.has(heirId) ? heirId : node.parentId;
    node.children.forEach(childId => {
      const child = tabTree.get(childId);
      if (child) {
        child.parentId = newParentId;
        if (newParentId) {
          const parent = tabTree.get(newParentId);
          if (parent) parent.children.push(childId);
        }
      }
    });
    tabTree.delete(tabId);
    // Not saved when the whole window closes: quitting Chrome closes every window, and the
    // saved tree is what the restored tabs are matched against after a restart. The next
    // change saves anyway.
    if (!isWindowClosing) saveTree();
  }
  // Keep the group's mirror current after a member tab closes (but the group itself
  // may still exist). If the whole group is closing, onRemoved handles the capture.
  if (affectedGroupId > -1) refreshGroupSnapshot(affectedGroupId);
  notifySidepanel('TAB_REMOVED', { tabId });
}

function onTabUpdated(tabId, changeInfo, tab) {
  log(`=== TAB UPDATED DEBUG === Tab ${tabId}`);
  log('changeInfo:', JSON.stringify(changeInfo));
  
  const node = tabTree.get(tabId);
  if (node) {
    if (changeInfo.title) node.title = changeInfo.title;
    if (changeInfo.url) node.url = changeInfo.url;
    if (changeInfo.favIconUrl) node.favIconUrl = changeInfo.favIconUrl;
    if (changeInfo.audible !== undefined) node.audible = changeInfo.audible;
    if (changeInfo.mutedInfo !== undefined) node.muted = changeInfo.mutedInfo.muted;

    if (changeInfo.pinned !== undefined) {
      node.pinned = changeInfo.pinned;
      // Promote children to root: their parent is about to stop being rendered.
      if (changeInfo.pinned) {
        [...node.children].forEach(childId => linkTreeEdge(childId, null));
        linkTreeEdge(tabId, null);
      }
      notifySidepanel('TAB_MOVED', {});
    }

    if (changeInfo.groupId !== undefined) {
      const oldGroupId = node.groupId;
      const newGroupId = changeInfo.groupId;
      node.groupId = newGroupId;
      // Chrome also takes a tab out of its group just before closing it; see recordClosedTab.
      if (newGroupId === -1 && oldGroupId > -1) node.leftGroup = { id: oldGroupId, at: Date.now() };

      // Keep nesting only while parent shares the same group; otherwise un-nest.
      if (newGroupId > -1) {
        const parent = node.parentId != null ? tabTree.get(node.parentId) : null;
        if (!parent || parent.groupId !== newGroupId) {
          linkTreeEdge(tabId, null);
        }
        notifySidepanel('TAB_MOVED', {});
      }

      if (oldGroupId > -1) refreshGroupSnapshot(oldGroupId);
      if (newGroupId > -1) refreshGroupSnapshot(newGroupId);
    }

    if (changeInfo.splitViewId !== undefined) {
      node.splitViewId = changeInfo.splitViewId;
      splitWrite(() => runSplitReconcile());
    }

    // Keep a grouped tab's mirror current when its title/url changes
    if ((changeInfo.title || changeInfo.url) && node.groupId > -1) {
      refreshGroupSnapshot(node.groupId);
    }

    saveTree();
    notifySidepanel('TAB_UPDATED', { tabId, changeInfo, tab });
  } else {
    console.warn(`⚠️ onTabUpdated called for tab ${tabId} but tab not in tabTree!`);
  }
}

function onTabActivated(activeInfo) {
  // Scope to the activated window: each window keeps its own active tab, so switching
  // tabs in one window must not clear another window's active flag.
  tabTree.forEach(node => {
    if (node.windowId === activeInfo.windowId) {
      node.active = node.tabId === activeInfo.tabId;
    }
  });
  notifySidepanel('TAB_ACTIVATED', { tabId: activeInfo.tabId });
}

function onTabAttached(tabId, attachInfo) {
  const node = tabTree.get(tabId);
  if (node) {
    // Children stay in the old window; if left nested under this tab they'd be filtered
    // out of that window's panel (parent now lives elsewhere), so promote them to root.
    node.children.forEach(childId => {
      const child = tabTree.get(childId);
      if (child) { child.parentId = null; child.level = 0; }
    });
    node.children = [];

    node.windowId = attachInfo.newWindowId;
    node.parentId = null;
    node.level = 0;
    saveTree();
    notifySidepanel('TAB_MOVED', {});
  }
}

function onTabDetached(tabId, detachInfo) {
  notifySidepanel('TAB_MOVED', {});
}

function onTabReplaced(addedTabId, removedTabId) {
  const node = tabTree.get(removedTabId);
  if (node) {
    tabTree.set(addedTabId, { ...node, tabId: addedTabId });
    tabTree.delete(removedTabId);

    // Re-point both link directions to the new id, else children fall to root
    // (their parentId no longer resolves) and the parent lists a dead child.
    if (node.parentId != null && tabTree.has(node.parentId)) {
      const parent = tabTree.get(node.parentId);
      parent.children = parent.children.map(id => (id === removedTabId ? addedTabId : id));
    }
    node.children.forEach(childId => {
      const child = tabTree.get(childId);
      if (child) child.parentId = addedTabId;
    });
    tabTree.forEach(other => {
      if (other.splitPartner === removedTabId) other.splitPartner = addedTabId;
      if (other.endedSplit?.partnerId === removedTabId) other.endedSplit.partnerId = addedTabId;
    });

    saveTree();
    if (node.groupId > -1) refreshGroupSnapshot(node.groupId);
    notifySidepanel('TAB_UPDATED', { tabId: addedTabId });
  }
}


// --- Messaging ---

async function notifySidepanel(type, data) {
  try {
    await chrome.runtime.sendMessage({ type, ...data });
  } catch (e) {
    // Ignore errors if no one is listening (e.g. sidepanel closed)
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Handle async logic inside a separate async scope, 
  // but return true immediately to keep channel open
  (async () => {
    if (message.type === 'GET_TREE') {
      // CRITICAL: Wait for initialization to complete before returning tree
      if (isInitializing && initializationPromise) {
        await initializationPromise;
      }
      // Clean up any stale tabs before building tree structure
      const liveTabs = await cleanupStaleTabsFromTree() ?? await chrome.tabs.query({});
      await splitWrite(() => runSplitReconcile(liveTabs));
      sendResponse({ tree: buildTreeStructure(liveTabs) });
    } else if (message.type === 'GET_BOOKMARKS') {
      const bookmarks = await chrome.bookmarks.getTree();
      sendResponse({ bookmarks: convertBookmarksToTreeFormat(bookmarks[0].children) });
    } else if (message.type === 'UPDATE_TREE') {
      updateTreeFromStructure(message.tree);
      sendResponse({ success: true });
    } else if (message.type === 'CLOSE_TAB') {
      chrome.tabs.remove(message.tabId);
      sendResponse({ success: true });
    } else if (message.type === 'ACTIVATE_TAB') {
      chrome.tabs.update(message.tabId, { active: true });
      sendResponse({ success: true });
    } else if (message.type === 'OPEN_BOOKMARK') {
      chrome.tabs.create({ url: message.url });
      sendResponse({ success: true });
    } else if (message.type === 'SET_TAB_PARENT') {
      // Set a tab's parent (used for duplicate to make it a child of original)
      const { tabId, parentId } = message;
      const node = tabTree.get(tabId);
      const parentNode = tabTree.get(parentId);

      // A cycle makes both nodes' subtree unreachable in buildTreeStructure (tabs
      // vanish from the panel while still open).
      if (node && parentNode && !wouldCreateCycle(tabTree, tabId, parentId)) {
        // Remove from old parent's children if it had one
        if (node.parentId && tabTree.has(node.parentId)) {
          const oldParent = tabTree.get(node.parentId);
          oldParent.children = oldParent.children.filter(id => id !== tabId);
        }
        
        // Set new parent
        node.parentId = parentId;
        
        // Add to new parent's children
        if (!parentNode.children.includes(tabId)) {
          parentNode.children.push(tabId);
        }
        
        saveTree();
        notifySidepanel('TAB_CREATED', {}); // Trigger tree reload
      }
      sendResponse({ success: true });
    } else if (message.type === 'GET_SAVED_GROUPS') {
      const { savedGroups = [] } = await chrome.storage.local.get('savedGroups');
      sendResponse({ savedGroups });
    } else if (message.type === 'SPLIT_TABS') {
      sendResponse(await splitWrite(() => splitTabs(message.anchorId, message.joinId)));
    } else if (message.type === 'SEPARATE_SPLIT') {
      sendResponse(await splitWrite(() => separateSplit(message.tabId)));
    } else if (message.type === 'REOPEN_CLOSED') {
      await reopenClosed(message.entryId, message.path || [], message.windowId);
      sendResponse({ success: true });
    } else if (message.type === 'RESTORE_SAVED_GROUP') {
      await restoreSavedGroup(message.savedGroupId);
      sendResponse({ success: true });
    } else if (message.type === 'DELETE_SAVED_GROUP') {
      await savedGroupsWrite(async () => {
        const { savedGroups = [] } = await chrome.storage.local.get('savedGroups');
        const filtered = savedGroups.filter(g => g.id !== message.savedGroupId);
        await chrome.storage.local.set({ savedGroups: filtered });
      });
      notifySidepanel('SAVED_GROUPS_UPDATED', {});
      sendResponse({ success: true });
    } else if (message.type === 'RESET_PINNED_TAB') {
      await resetPinnedTab(message.tabId);
      sendResponse({ success: true });
    } else if (message.type === 'RESTORE_TREE_STRUCTURE') {
      // Re-apply nesting the panel captured before grouping. Set groupId eagerly first so
      // onTabUpdated's same-group check keeps these edges regardless of event order.
      const edges = message.edges || [];
      if (message.groupId > -1) {
        edges.forEach(({ tabId }) => { const n = tabTree.get(tabId); if (n) n.groupId = message.groupId; });
      }
      applyTreeEdges(edges);
      notifySidepanel('TAB_MOVED', {});
      sendResponse({ success: true });
    }
  })();
  return true; // Keep channel open for async response
});

function updateTreeFromStructure(nodes, parentId = null, level = 0) {
  nodes.forEach(node => {
    const tabId = parseInt(node.key);
    const existing = tabTree.get(tabId);
    if (existing) {
      existing.parentId = parentId;
      existing.level = level;
      existing.children = node.children ? node.children.map(c => parseInt(c.key)) : [];
    }
    if (node.children && node.children.length > 0) {
      updateTreeFromStructure(node.children, tabId, level + 1);
    }
  });
  saveTree();
}

function saveTree() {
  normalizeSplitPairs(tabTree).forEach(({ tabId, parentId }) => linkTreeEdge(tabId, parentId));
  const treeObj = {};
  tabTree.forEach((node, id) => {
    treeObj[id] = node;
  });
  chrome.storage.local.set({ tabTree: treeObj });
}

function buildTreeStructure(liveTabs = []) {
  const roots = [];
  const nodeMap = new Map(); // Tab Nodes
  const groupNodeMap = new Map(); // Group Nodes
  const pairs = splitRows(tabTree, liveTabs);
  const pairOfAnchor = new Map(pairs.map(pair => [pair.anchorId, pair]));
  const anchorOfPartner = new Map(pairs.map(pair => [pair.partnerId, pair.anchorId]));
  const isCurrent = new Set(liveTabs.filter(t => t.active).map(t => t.id));

  // 1. Create Nodes for Groups
  groupMap.forEach(group => {
    // We prefix key with 'group_' to distinguish from tab IDs
    const groupKey = `group_${group.id}`;
    // Map Chrome colors to known CSS classes or data attributes
    const groupNode = {
      key: groupKey,
      title: group.title, // '' for untitled; labeled after assembly, once children are known
      folder: true,
      expanded: !group.collapsed,
      children: [],
      icon: 'waiting', // The frontend 'enhanceTitle' will handle component rendering based on data.isGroup
      data: {
        groupId: group.id,
        windowId: group.windowId,
        color: group.color, // "blue", "red", etc.
        isGroup: true
      }
    };
    groupNodeMap.set(group.id, groupNode);
  });

  // 2. Create Nodes for Tabs
  tabTree.forEach((node, id) => {
    if (anchorOfPartner.has(id)) return;
    const pair = pairOfAnchor.get(id);
    const halves = pair && [pair.left, pair.right].map(tabId => {
      const half = tabTree.get(tabId);
      return {
        tabId, title: half.title, url: half.url, favIconUrl: half.favIconUrl,
        audible: half.audible, muted: half.muted, current: isCurrent.has(tabId)
      };
    });
    nodeMap.set(id, {
      key: String(id),
      title: halves ? halves.map(h => h.title).join(' · ') : node.title,
      expanded: true,
      children: [],
      data: {
        split: halves,
        tabId: node.tabId,
        windowId: node.windowId,
        url: node.url,
        active: halves ? halves.some(h => h.current) : node.active,
        favIconUrl: node.favIconUrl,
        groupId: node.groupId, // Ensure this is passed
        audible: node.audible, // Pass audio state to sidepanel
        muted: node.muted, // Pass muted state to sidepanel
        pinned: node.pinned
      }
    });
  });

  // 3. Assemble Tree
  tabTree.forEach((node, id) => {
    const treeNode = nodeMap.get(id);

    if (node.pinned || !treeNode) return;

    // Logic: Nesting (custom) > Grouping (native) > Root
    // Nest only when child and parent share group membership; otherwise a child in a
    // different group (or ungrouped) would render inside its parent's group folder,
    // misrepresenting Chrome's membership. A pinned parent is never drawn, so nesting
    // under it would drop this node from the render entirely.
    // A partner has no row of its own; anything still under it is drawn under its pair.
    const parentId = anchorOfPartner.get(node.parentId) ?? node.parentId;
    const parentNode = parentId != null ? tabTree.get(parentId) : null;
    const sharesParentGroup = parentNode && parentNode.groupId === node.groupId && !parentNode.pinned;
    if (parentId && nodeMap.has(parentId) && sharesParentGroup) {
      // Child of another tab -> Stay nested (Hybrid Model)
      nodeMap.get(parentId).children.push(treeNode);
    } else if (node.groupId !== undefined && node.groupId !== null && node.groupId > -1 && groupNodeMap.has(node.groupId)) {
      // Child of a Group -> Go into Group Folder
      log(`Tab ${id} (${node.title}) -> Group ${node.groupId} | Group exists: ${groupNodeMap.has(node.groupId)}`);
      groupNodeMap.get(node.groupId).children.push(treeNode);
    } else {
      // Root Tab
      if (node.groupId && node.groupId > -1) {
        console.warn(`Tab ${id} (${node.title}) has groupId ${node.groupId} but group not found in groupNodeMap!`);
        console.warn(`Available groups:`, Array.from(groupNodeMap.keys()));
      }
      roots.push(treeNode);
    }
  });

  // 4. Sort helper: Sort children by tab ID descending (newest first)
  const sortByNewest = (arr) => {
    arr.sort((a, b) => {
      // Groups don't have tabId, use groupId (keep groups at top, sorted by creation)
      const aId = a.data.tabId || 0;
      const bId = b.data.tabId || 0;
      return bId - aId; // Descending (higher ID = newer = first)
    });
    // Recursively sort children
    arr.forEach(node => {
      if (node.children && node.children.length > 0) {
        sortByNewest(node.children);
      }
    });
  };

  // 5. Combine Groups and Roots
  // Filter out empty groups (no children = group was closed or is stale)
  const groupNodes = Array.from(groupNodeMap.values()).filter(g => g.children.length > 0);

  groupNodes.forEach(g => {
    if (g.title) return;
    const all = [];
    const walk = (nodes) => nodes.forEach(n => {
      all.push(...(n.data.split ?? [n.data]));
      if (n.children) walk(n.children);
    });
    walk(g.children);
    g.title = untitledGroupLabel(all);
  });

  // Sort group children (tabs inside groups) by newest first
  groupNodes.forEach(g => sortByNewest(g.children));

  // Sort groups themselves by creation (groupId ascending - older groups first, or you can reverse)
  groupNodes.sort((a, b) => a.data.groupId - b.data.groupId);

  // Sort root tabs by newest first
  sortByNewest(roots);

  return [...groupNodes, ...roots];
}

// Convert Chrome bookmarks to Fancytree format
function convertBookmarksToTreeFormat(bookmarkNodes) {
  const result = [];
  
  bookmarkNodes.forEach(node => {
    // Skip empty folders or system folders we don't want to show
    if (!node.title && !node.url) return;
    
    const treeNode = {
      key: `bookmark_${node.id}`,
      title: node.title || 'Untitled',
      folder: !node.url, // Folders don't have URLs
      expanded: false, // Collapsed by default for performance
      children: [],
      data: {
        isBookmark: true,
        bookmarkId: node.id,
        url: node.url,
        dateAdded: node.dateAdded
      }
    };
    
    // Recursively process children
    if (node.children && node.children.length > 0) {
      treeNode.children = convertBookmarksToTreeFormat(node.children);
    }
    
    result.push(treeNode);
  });
  
  return result;
}
