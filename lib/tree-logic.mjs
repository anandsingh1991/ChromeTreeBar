// Pure, chrome.*-free tree/dedup/cap logic for Saved Groups + tree-preserving grouping (v1.2.0).
// Imported by background.js (module service worker) and by tasks/test-tree-logic.mjs.
// Keep this file free of any chrome.* / DOM references so it stays unit-testable in Node.

/**
 * Build a group's snapshot tab list with stable tempIds and intra-group parent edges.
 * @param {Array<{id:number,title:string,url:string}>} groupTabs  tabs in desired order
 * @param {Map<number,{parentId:number|null}>} tabTree            live tree (tabId -> node)
 * @returns {Array<{title:string,url:string,tempId:number,parentTempId:number|null}>}
 */
export function buildParentTempMap(groupTabs, tabTree) {
  const idToTemp = new Map();
  groupTabs.forEach((t, i) => idToTemp.set(t.id, i)); // tempId = index within the snapshot

  return groupTabs.map((t, i) => {
    const node = tabTree.get(t.id);
    const parentId = node ? node.parentId : null;
    // Only encode the edge when the parent is ALSO inside this group; otherwise it becomes a root.
    const parentTempId =
      parentId != null && idToTemp.has(parentId) ? idToTemp.get(parentId) : null;
    return { title: t.title, url: t.url, tempId: i, parentTempId };
  });
}

/**
 * After restore, map every reopened snapshot tab to its intended parent (or root).
 * Tabs that failed to reopen are skipped; edges pointing at a skipped parent fall back to root.
 * @param {Array<{tempId:number,parentTempId:number|null}>} snapshotTabs
 * @param {Map<number,number>} tempIdToNewTabId  tempId -> freshly created tabId
 * @returns {Array<{tabId:number,parentId:number|null}>}
 */
export function computeRestoreAssignments(snapshotTabs, tempIdToNewTabId) {
  const assignments = [];
  for (const t of snapshotTabs) {
    const tabId = tempIdToNewTabId.get(t.tempId);
    if (tabId == null) continue;
    const parentId =
      t.parentTempId != null ? (tempIdToNewTabId.get(t.parentTempId) ?? null) : null;
    assignments.push({ tabId, parentId });
  }
  return assignments;
}

/**
 * Dedup saved groups by name+color. On match: update tabs + lastUsed and move to front.
 * Otherwise prepend the new snapshot.
 *
 * Only NAMED groups dedupe: Chrome groups are unnamed by default (name === ''), so
 * matching on an empty name would collapse two unrelated untitled groups of the same
 * color into one and lose the first's tabs. Untitled groups always get their own entry.
 */
export function dedupeSavedGroup(savedGroups, newSnap) {
  const hasName = newSnap.name != null && newSnap.name.trim() !== '';
  const idx = hasName
    ? savedGroups.findIndex((g) => g.name === newSnap.name && g.color === newSnap.color)
    : -1;
  if (idx >= 0) {
    const updated = { ...savedGroups[idx], tabs: newSnap.tabs, lastUsed: newSnap.lastUsed };
    const rest = savedGroups.filter((_, i) => i !== idx);
    return [updated, ...rest];
  }
  return [newSnap, ...savedGroups];
}

/**
 * Display label for a group with no user-set title. Chrome shows the shared hostname
 * when every tab is on one site; there is no single host for a mixed group, so fall
 * back to a count. Never returns '' so a group row is always identifiable.
 *
 * Takes every tab in the group, nested ones included — group membership is flat in
 * Chrome, and a group can be formed entirely from nested tabs.
 * @param {Array<{url?:string}>} tabs
 */
export function untitledGroupLabel(tabs) {
  const list = tabs || [];
  if (list.length === 0) return 'Empty group';

  const hosts = new Set();
  for (const t of list) {
    let host = null;
    try {
      const u = new URL(t.url);
      // Only http(s) has a meaningful site host: chrome://newtab/ parses with
      // hostname 'newtab', which would read as a real shared site.
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        host = u.hostname.replace(/^www\./, '');
      }
    } catch {
      host = null;
    }
    hosts.add(host);
  }

  const [only] = hosts;
  if (hosts.size === 1 && only) return only;
  return list.length === 1 ? '1 tab' : `${list.length} tabs`;
}

/**
 * Decide which pin each unidentified pinned tab in one window is a copy of.
 *
 * Exact URL comes first and prefers a pin not yet claimed. Outside `byPosition` it falls
 * back to a claimed pin, so a second copy (e.g. Ctrl+Shift+T on a pin that already
 * reopened) is reported as a duplicate rather than mistaken for a new pin.
 *
 * `byPosition` is only safe right after a browser restart: Chrome restores copies at the
 * page they had navigated to and tab ids carry no identity, so leftovers are paired in
 * strip order with pins that have no copy in the window. Any pairing is harmless there
 * because every copy is then sent back to its pin's URL.
 * @param {Array<{id:number,url:string}>} tabs  in window order
 * @param {Array<{id:string,url:string}>} pins  in strip order
 * @param {{presentPinIds?:Set<string>, byPosition?:boolean}} [opts]
 *   presentPinIds: pins already identified in this window
 * @returns {{matches:Array<{tabId:number,pinId:string}>, unmatched:number[]}}
 */
export function matchPinnedTabs(tabs, pins, { presentPinIds = new Set(), byPosition = false } = {}) {
  const claimed = new Set(presentPinIds);
  const matches = [];
  const leftovers = [];
  for (const tab of tabs) {
    const pin =
      pins.find((p) => p.url === tab.url && !claimed.has(p.id)) ||
      (byPosition ? null : pins.find((p) => p.url === tab.url));
    if (pin) {
      claimed.add(pin.id);
      matches.push({ tabId: tab.id, pinId: pin.id });
    } else {
      leftovers.push(tab);
    }
  }

  if (!byPosition) return { matches, unmatched: leftovers.map((t) => t.id) };

  const free = pins.filter((p) => !claimed.has(p.id));
  const unmatched = [];
  leftovers.forEach((tab, i) => {
    if (i < free.length) matches.push({ tabId: tab.id, pinId: free[i].id });
    else unmatched.push(tab.id);
  });
  return { matches, unmatched };
}

/** Cap to `limit`, dropping the oldest by lastUsed. */
export function capSavedGroups(savedGroups, limit) {
  if (savedGroups.length <= limit) return savedGroups;
  // Treat a missing lastUsed (legacy storage) as oldest, else NaN comparisons make
  // the sort indeterminate and the cap can drop recently-used groups.
  const ts = (g) => (typeof g.lastUsed === 'number' ? g.lastUsed : 0);
  return [...savedGroups].sort((a, b) => ts(b) - ts(a)).slice(0, limit);
}

/**
 * Bookmarks as search results: only the matches and the folders leading to them, without
 * the top-level folders (Bookmarks bar, Other bookmarks), and with a folder that holds just
 * one folder merged into it ("Work › Projects"). A matching folder keeps all its contents,
 * as the tree's branch filter shows them.
 * @param {Array} topLevel  bookmark tree nodes, in the panel's {title, folder, children} shape
 * @param {(node:object) => boolean} matches
 */
export function compactBookmarkResults(topLevel, matches) {
  const prune = (node) => {
    if (matches(node)) return node;
    if (!node.folder) return null;
    const children = (node.children || []).map(prune).filter(Boolean);
    return children.length ? { ...node, children } : null;
  };
  const merge = (node) => {
    if (!node.folder) return node;
    let merged = { ...node, children: node.children || [] };
    while (merged.children.length === 1 && merged.children[0].folder) {
      const only = merged.children[0];
      merged = { ...merged, title: `${merged.title} › ${only.title}`, children: only.children || [] };
    }
    return { ...merged, expanded: true, children: merged.children.map(merge) };
  };
  return topLevel.flatMap((root) => prune(root)?.children || []).map(merge);
}

/**
 * Pairs the tabs Chrome restores after a restart with the saved tree, whose tab and window
 * ids are from the previous session, so the nesting can be put back as each tab arrives.
 *
 * A tab pairs with the first unpaired saved tab with the same URL, so the copies of a URL
 * pair up in order. Windows pair on their first match: after that a window's tabs only pair
 * with tabs saved in its window. `match` returns the parent links that become known, which
 * includes earlier tabs whose saved parent is this one; calling it again for a tab returns
 * its links again instead of pairing it a second time.
 * @param {Array<{tabId:number, windowId:number, index:number, url:string, parentId:?number, pinned?:boolean}>} saved
 * @returns {{match(tab:{id:number, windowId:number, url?:string, pendingUrl?:string}):
 *   Array<{tabId:number, parentId:?number}>|null, readonly remaining:number}}
 */
export function createRestoreMatcher(saved) {
  const pending = saved
    .filter((n) => !n.pinned && n.url)
    .sort((a, b) => a.windowId - b.windowId || a.index - b.index);
  const parentOf = new Map(saved.map((n) => [n.tabId, n.parentId ?? null]));
  const newIdOf = new Map(); // saved tab id -> restored tab id
  const savedIdOf = new Map(); // restored tab id -> saved tab id
  const savedWindowOf = new Map(); // restored window id -> saved window id
  const pairedWindows = new Set();

  const linksFor = (newId) => {
    const savedId = savedIdOf.get(newId);
    const links = [{ tabId: newId, parentId: newIdOf.get(parentOf.get(savedId)) ?? null }];
    for (const [childSavedId, childNewId] of newIdOf) {
      if (parentOf.get(childSavedId) === savedId) links.push({ tabId: childNewId, parentId: newId });
    }
    return links;
  };

  return {
    get remaining() { return pending.length; },
    match(tab) {
      if (savedIdOf.has(tab.id)) return linksFor(tab.id);
      const url = tab.url || tab.pendingUrl;
      if (!url) return null;
      const savedWindow = savedWindowOf.get(tab.windowId);
      const i = pending.findIndex((n) => n.url === url &&
        (savedWindow === undefined ? !pairedWindows.has(n.windowId) : n.windowId === savedWindow));
      if (i < 0) return null;
      const [node] = pending.splice(i, 1);
      if (savedWindow === undefined) {
        savedWindowOf.set(tab.windowId, node.windowId);
        pairedWindows.add(node.windowId);
      }
      newIdOf.set(node.tabId, tab.id);
      savedIdOf.set(tab.id, node.tabId);
      return linksFor(tab.id);
    },
  };
}

/**
 * Turns the tabs removed together in one action into Recently closed entries, one per closed
 * tree: a tab closed with tabs under it becomes one branch entry holding them, and closing a
 * window gives its top-level tabs and branches. Parent links are read both ways because a
 * parent removed first has already handed its children up the tree by the time they go.
 * @param {Array<{tabId:number, parentId:?number, childrenIds?:number[], title:string, url:string, favIconUrl?:string}>} records
 *   in removal order
 * @returns {Array<{tabId:number, parentTabId:?number, title:string, url:string, favIconUrl?:string, children:Array}>}
 *   one per root, in removal order; parentTabId is the parent the root had, outside the batch
 */
export function buildClosedEntries(records) {
  const ids = new Set(records.map((r) => r.tabId));
  const parentOf = new Map();
  const isAncestor = (a, b) => {
    for (let cursor = a, hops = 0; cursor != null && hops <= records.length; hops++) {
      if (cursor === b) return true;
      cursor = parentOf.get(cursor);
    }
    return false;
  };
  const link = (child, parent) => {
    if (child === parent || parentOf.has(child) || !ids.has(child) || !ids.has(parent)) return;
    if (isAncestor(parent, child)) return;
    parentOf.set(child, parent);
  };
  // Children lists first, in removal order: a child's own parent id may already point past a
  // parent that went before it, while that parent's list still names it.
  records.forEach((r) => (r.childrenIds || []).forEach((c) => link(c, r.tabId)));
  records.forEach((r) => link(r.tabId, r.parentId));

  const node = (r) => ({
    tabId: r.tabId,
    title: r.title,
    url: r.url,
    favIconUrl: r.favIconUrl,
    children: records.filter((c) => parentOf.get(c.tabId) === r.tabId).map(node),
  });
  return records
    .filter((r) => !parentOf.has(r.tabId))
    .map((r) => ({ ...node(r), parentTabId: r.parentId ?? null }));
}

/** Tabs in a Recently closed entry or node, itself included. */
export function countClosedTabs(node) {
  return 1 + node.children.reduce((sum, c) => sum + countClosedTabs(c), 0);
}

/**
 * Takes one node (and everything under it) out of the Recently closed list. `path` is the list
 * of child indexes from the entry's root; an empty path takes the whole entry.
 * @returns {{entries:Array, taken:object, parentTabId:?number}|null} the new list, the node,
 *   and the old tab id of the parent it was under; null if the entry or path no longer exists
 */
export function takeFromClosed(entries, entryId, path = []) {
  const index = entries.findIndex((e) => e.id === entryId);
  if (index < 0) return null;
  const entry = entries[index];
  if (path.length === 0) {
    return { entries: entries.filter((_, i) => i !== index), taken: entry, parentTabId: entry.parentTabId ?? null };
  }
  const without = (node, [first, ...rest]) => {
    const child = node.children[first];
    if (!child) return null;
    if (rest.length === 0) {
      return { node: { ...node, children: node.children.filter((_, i) => i !== first) }, taken: child, parentTabId: node.tabId };
    }
    const inner = without(child, rest);
    if (!inner) return null;
    const children = node.children.map((c, i) => (i === first ? inner.node : c));
    return { ...inner, node: { ...node, children } };
  };
  const result = without(entry, path);
  if (!result) return null;
  return {
    entries: entries.map((e, i) => (i === index ? result.node : e)),
    taken: result.taken,
    parentTabId: result.parentTabId,
  };
}

// --- Split view ---
// A pair is recorded on its anchor's node (splitPartner = the partner's tab id) and counts only
// while both tabs share a live splitViewId. In storage the partner has the anchor's parent and
// no children of its own (normalizeSplitPairs), so the pair can be drawn as the anchor's row.

// Flip to true only if Chrome keeps the previously current tab current after its own split
// actions (design Open Question 1); otherwise the older tab is always the anchor.
export const ANCHOR_PREFERS_CURRENT = false;

/** True if making `parentId` the parent of `tabId` would form a cycle. Bounded by map size. */
export function wouldCreateCycle(nodes, tabId, parentId) {
  let cursor = parentId;
  let hops = 0;
  while (cursor != null && hops++ <= nodes.size) {
    if (cursor === tabId) return true;
    const node = nodes.get(cursor);
    cursor = node ? node.parentId : null;
  }
  return false;
}

/**
 * Chrome's live split pairs: tabs sharing a splitViewId > -1, exactly two per id.
 * @param {Array<{id:number,index:number,splitViewId?:number}>} liveTabs
 * @returns {Array<{splitViewId:number,left:number,right:number}>}
 */
export function livePairs(liveTabs) {
  const byId = new Map();
  for (const tab of liveTabs) {
    if (!(tab.splitViewId > -1)) continue;
    if (!byId.has(tab.splitViewId)) byId.set(tab.splitViewId, []);
    byId.get(tab.splitViewId).push(tab);
  }
  const pairs = [];
  byId.forEach((tabs, splitViewId) => {
    if (tabs.length !== 2) return;
    const [left, right] = tabs[0].index <= tabs[1].index ? tabs : [tabs[1], tabs[0]];
    pairs.push({ splitViewId, left: left.id, right: right.id });
  });
  return pairs;
}

/** The anchor of a pair that has no record yet. A tab opened into a split has the higher id. */
export function chooseSplitAnchor(a, b, { currentTabId, preferCurrent = ANCHOR_PREFERS_CURRENT } = {}) {
  if (preferCurrent && (currentTabId === a || currentTabId === b)) return currentTabId;
  return Math.min(a, b);
}

/**
 * Compare pair records with Chrome's live pairs.
 * @param {Map<number,{parentId:number|null,splitPartner?:number}>} nodes
 * @param {Array} liveTabs
 * @param {{formNew:boolean, currentTabIds?:Set<number>}} options  formNew: a pair without a
 *   record was made now, so its joining tab's own children move to that tab's parent.
 * @returns {{keep:number[], drop:number[], add:Array<{anchorId:number,partnerId:number}>,
 *   edges:Array<{tabId:number,parentId:number|null}>}}
 */
export function reconcileSplits(nodes, liveTabs, { formNew, currentTabIds = new Set() }) {
  const pairs = livePairs(liveTabs).filter(p => nodes.has(p.left) && nodes.has(p.right));
  const otherHalf = new Map();
  pairs.forEach(({ left, right }) => { otherHalf.set(left, right); otherHalf.set(right, left); });

  const keep = [];
  const drop = [];
  const recorded = new Set();
  nodes.forEach((node, tabId) => {
    if (node.splitPartner == null) return;
    // A tab already counted in another record can't anchor a second one.
    if (!recorded.has(tabId) && otherHalf.get(tabId) === node.splitPartner) {
      keep.push(tabId);
      recorded.add(tabId);
      recorded.add(node.splitPartner);
    } else {
      drop.push(tabId);
    }
  });

  const add = [];
  const edges = [];
  pairs.forEach(({ left, right }) => {
    if (recorded.has(left) || recorded.has(right)) return;
    const currentTabId = currentTabIds.has(left) ? left : currentTabIds.has(right) ? right : undefined;
    const anchorId = chooseSplitAnchor(left, right, { currentTabId });
    const partnerId = anchorId === left ? right : left;
    add.push({ anchorId, partnerId });
    if (formNew) {
      const partnerParent = nodes.get(partnerId).parentId ?? null;
      nodes.forEach((node, tabId) => {
        if (node.parentId === partnerId) edges.push({ tabId, parentId: partnerParent });
      });
    }
  });
  return { keep, drop, add, edges };
}

/**
 * Edges that put every recorded partner next to its anchor with no children of its own. The
 * partner's children go under the anchor, or up to the partner's parent when the anchor is one
 * of the partner's descendants (going under the anchor would then form a cycle).
 * @param {Map<number,{parentId:number|null,splitPartner?:number}>} nodes  not modified
 * @returns {Array<{tabId:number,parentId:number|null}>}
 */
export function normalizeSplitPairs(nodes) {
  const parentOf = new Map();
  nodes.forEach((node, tabId) => parentOf.set(tabId, node.parentId ?? null));
  const edges = [];
  const link = (tabId, parentId) => {
    if (parentOf.get(tabId) === parentId) return;
    parentOf.set(tabId, parentId);
    edges.push({ tabId, parentId });
  };
  const isDescendant = (tabId, ancestorId) => {
    let cursor = parentOf.get(tabId);
    let hops = 0;
    while (cursor != null && hops++ <= nodes.size) {
      if (cursor === ancestorId) return true;
      cursor = parentOf.get(cursor) ?? null;
    }
    return false;
  };

  nodes.forEach((anchor, anchorId) => {
    const partnerId = anchor.splitPartner;
    if (partnerId == null || partnerId === anchorId || !nodes.has(partnerId)) return;
    const children = [...parentOf].filter(([, parentId]) => parentId === partnerId).map(([tabId]) => tabId);
    const target = isDescendant(anchorId, partnerId) ? parentOf.get(partnerId) : anchorId;
    children.forEach(childId => link(childId, target));
    link(partnerId, parentOf.get(anchorId));
  });
  return edges;
}

/**
 * The pairs to draw: every record whose two tabs are a live pair, halves in Chrome's order.
 * @returns {Array<{anchorId:number,partnerId:number,left:number,right:number}>}
 */
export function splitRows(nodes, liveTabs) {
  const pairOf = new Map();
  livePairs(liveTabs).forEach(pair => { pairOf.set(pair.left, pair); pairOf.set(pair.right, pair); });
  const rows = [];
  nodes.forEach((node, anchorId) => {
    const pair = pairOf.get(anchorId);
    if (node.splitPartner == null || !pair) return;
    if (pair.left !== node.splitPartner && pair.right !== node.splitPartner) return;
    rows.push({ anchorId, partnerId: node.splitPartner, left: pair.left, right: pair.right });
  });
  return rows;
}
