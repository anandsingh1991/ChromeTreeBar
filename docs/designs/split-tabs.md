# Split tabs in the ChromeTreeBar panel

*   **Author:** Anand Singh
*   **Status:** Approved; phases 1–4 implemented, phase 5 (Reverse position) waits on Open Question 3
*   **Date:** 2026-12-19

--------------------------------------------------------------------------------

## Overview

Chrome 145 added split view: two tabs shown side by side in one window, one of them current. Chrome 155 let extensions see and change splits without any permission: every tab has a `splitViewId`, and `tabs.createSplit` and `tabs.unsplit` pair and separate tabs. ChromeTreeBar shows the window's tabs as its own tree (nesting, groups as folders, newest first), not in Chrome's tab order. This design makes the panel show each split pair together, lets the user split two tabs, reverse a pair's sides, separate it and close one side from the panel, and keeps the panel consistent with splits made in Chrome's own UI.

### Requester decisions

The person who asked for this feature (the requester) decided the following on 2026-12-19; the design follows them.

1.  A pair is drawn as one row inside a shared outline, with its two halves side by side in Chrome's left-to-right order, as Chrome's own vertical tabs show a split (changed from one below the other on 2026-12-19).
2.  A pair takes the tree position of one of its tabs, the anchor. The other tab moves next to it; that tab's own children do not come with it but move up to its old parent.
3.  The same rule applies whether the split was made in the panel or in Chrome.
4.  From the panel: split two selected tabs, split a tab with the current tab, reverse the sides, separate, close one side.
5.  A pair can be dragged, nested under other tabs, and have tabs nested under it.
6.  Pinned tabs are not eligible for splits from the panel; pinned splits made in Chrome are out of scope.
7.  Chrome below 155 shows no split features.

### Terms

*   **Half:** one of the two tabs in a split.
*   **Line:** how one half is drawn inside the pair's row (the left or right part of it).
*   **Anchor:** the half whose tree position the pair takes. The pair's row uses the anchor's tab id as its key.
*   **Partner:** the other half. Used only in this sense.
*   **Joining tab:** in a split that forms, the half that moves next to the anchor; it is the partner.
*   **Pair record:** the field `splitPartner` on the anchor's stored node, holding the partner's tab id.
*   **Current tab:** the tab Chrome shows as active in this window. In a split, one half is current.
*   **Single-tab row:** a tree row for one ordinary tab (not a group, not a pair). **Split row:** the row drawn for a pair.
*   **Pinned strip:** the row of pinned tabs above the tree, drawn as pills; pinned tabs never appear in the tree. **Keep pinned tabs:** the extension's setting that keeps the same pinned tabs in every window and moves them to the same order (`syncPinOrder`).
*   **Saved groups:** the extension's own list of closed tab groups, with their nesting. **Recently closed:** the extension's own list of closed tabs and branches. **Restart restore:** after a browser restart, for 60 000 ms, the extension links restored tabs to their old parents by matching URLs.
*   **`TAB_MOVED`:** the background's message that makes the panel reload the whole tree.
*   **Test browser:** a Chrome 159 instance driven by automation with the unpacked extension; used for scripted checks. **Real Chrome:** the requester's own browser; used for checks that need a person (Chrome's own menus, mouse drags, visual glitches).

### Chrome behaviour this design relies on

Measured in the test browser (Chrome 159) on 2026-12-19, or stated in the Chrome documentation.

1.  Every tab has `splitViewId`; `-1` (`tabs.SPLIT_VIEW_ID_NONE`) means not split. Before Chrome 155 the property is missing.
2.  `tabs.createSplit([a, b])` needs the two tabs next to each other in Chrome's tab order, not already split, and in the same window, pinned state and group. The order of the array does not matter; Chrome's tab order decides which is left.
3.  Only one half is current; both report `highlighted: true`.
4.  `tabs.move` on a split tab, one half or both, ends the split.
5.  Pinning one half ends the split.
6.  `tabs.group` or `tabs.ungroup` on one half moves both halves and keeps the split, including into a distant existing group and out of the middle of a group.
7.  `tabs.duplicate` on a half ends the split, and the copy lands between the two tabs.
8.  Closing one half fires `onUpdated` with `splitViewId: -1` for both halves, then `onRemoved` for the closed one.
9.  `tabs.create({ splitWithTabId })` creates the new tab just after the existing one, current and split; its `onCreated` has `splitViewId: -1` and no opener.
10. There is no API to reverse sides, set orientation or move the divider. Separating, moving the left tab after the right one and splitting again reverses the sides; the pair gets a new `splitViewId`, and the half that was current stays current.

Sources: [Chrome for Developers, "Enhance multitasking extensions with the new Tabs Split View API"](https://developer.chrome.com/blog/split-view-api-extensions), [chrome.tabs API reference](https://developer.chrome.com/docs/extensions/reference/api/tabs), [Google Chrome Help, "Use split view for multitasking in Chrome"](https://support.google.com/chrome/answer/16971124).

## The Problem

A user who splits two tabs in Chrome sees them joined in Chrome's tab strip, but the panel shows them as two unrelated rows, which can sit anywhere in the tree: one nested under a parent, the other at the top level. Nothing in the panel says the two belong together or which one is on screen next to the current tab. The panel also offers no way to split two tabs the user can see in the tree, or to separate, reverse or close one side of a split, so the user has to switch to Chrome's tab strip, where the tree structure is not visible.

## Goals

*   A split pair made anywhere (the panel, Chrome's tab strip, menus or shortcut, another extension) appears as one row with its two halves side by side after the `TAB_MOVED` reload that follows Chrome's `splitViewId` change, and goes back to two rows after the reload that follows the split ending.
*   The two halves are in Chrome's left-to-right order. The current half's line uses the current-line style; the other half's line uses the on-screen style while its partner is current.
*   From the panel's right-click menu the user can split two tabs ("New split view" for two selected tabs, "New split view with current tab" for one right-clicked tab), separate a pair ("Separate split view"), and close one side, with the result visible in both the panel and Chrome. "Reverse position" is included if Open Question 3 passes.
*   A pair behaves as one unit in the tree: it can be dragged, nested under another tab, have tabs nested under it, and be moved into and out of tab groups, and none of these separate the split (Chrome behaviour 6).
*   No panel action separates a split the user did not ask to change, except dragging a pinned split's pill in the pinned strip (pinned splits are out of scope).
*   Forming, ending and finding a split never makes a tab disappear from the panel. The only tabs whose parent changes are: the joining tab, which moves next to the anchor; the joining tab's own children, which move to its old parent when a split forms (requester decision 2); and the anchor's nested tabs when the anchor closes, which go to the partner.
*   Splits made in the panel and in Chrome give the same tree (requester decision 3), whether or not the background service worker was asleep.
*   On Chrome below 155 the panel works exactly as it does today, with no split items and no errors.
*   No new permissions and no new install warnings.

## Non-Goals

*   Pinned splits. The panel never splits pinned tabs, and "Pin tab" is not offered on split rows. A pinned split made in Chrome shows as two ordinary pills; dragging one separates it (Chrome behaviour 4). `syncPinOrder` skips split tabs so it never separates them.
*   Choosing side-by-side or stacked orientation, or the divider position (no API).
*   "Open link in split view" and "Add tab to new split view" (a new tab beside the current one) from the panel.
*   Splitting tabs in different groups. The panel offers splitting only when both tabs are in the same group or both are ungrouped; Chrome's own menu still covers the other cases.
*   Recreating splits from Recently closed, Saved groups or restart restore. Those features bring back tabs, not splits.
*   Splits of more than two tabs (Chrome has none).

## Open Questions

*   **1. Which half is current right after Chrome's own split actions?** Gates step 2 of the anchor rule. Resolved by a manual test in real Chrome 155+ for "New split view with current tab", dragging a tab to the window edge, and Cmd+Option+N. If in all three the tab that was current before the split is still current right after, add step 2 ("the current half is the anchor"), with the current tab id taken from the live tabs; otherwise leave it out.
*   **2. Does Chrome restore splits after a browser restart?** Answered 2026-12-19 in Chrome 158: yes, after quitting with Cmd+Q under "Continue where you left off", and the panel shows the pair as one row. Closing the last window with its close button on macOS doesn't quit Chrome, so the next window opens fresh (the closed one is in History → Recently closed). Nothing to build.
*   **3. Does the emulated Reverse position show a visible glitch?** Gates "Reverse position". Resolved by a manual test in real Chrome. It is cut if the page area goes blank or unsplit for a moment, or the divider moves from where it was. If cut, phase 5 is dropped: the menu item, the `REVERSE_SPLIT` message and handler, and their checks.
*   **4. What happens when a pair is dragged to another window?** Expected: both halves attach to the new window; the existing attach rule makes each a top-level row there; if Chrome keeps them split, the reconcile keeps the pair record and the pair is drawn at the anchor's new place; if Chrome ends the split, the end rule applies. Resolved by a manual test; no extra code is planned for either outcome.
*   **5. What happens on `onReplaced` for one half?** `onTabReplaced` already re-points tab ids in both directions; it is extended to the pair record. The reconcile handles both outcomes (still split or not). Recorded in the QA checklist.

## Critical User Journeys (CUJs)

### CUJ 1: Split two selected tabs

*   **Given**: Chrome 155+. A is the current tab and is nested under P. B is another unpinned tab in the same group state as A, at the top level, with a child C. Neither is split.
*   **When**: The user Ctrl/Cmd-clicks B. The panel's existing selection adds the current tab first, so the selection is [A, B]. The user right-clicks and chooses "New split view".
*   **Then**: Chrome shows A and B side by side. The panel shows one split row (A and B in Chrome's left-to-right order) under P, where A was. C moves to B's old parent (the top level). No other tab changes parent. If Chrome refuses the split, the tree and Chrome's tab order are as they were.
*   To split two tabs neither of which is current, the user first Ctrl/Cmd-clicks the current tab's row to remove it from the selection, or selects a Shift range.

### CUJ 2: Split a tab with the current tab

*   **Given**: Chrome 155+. A is the current tab; B is another unpinned tab in the same group state; neither is split.
*   **When**: The user right-clicks B and chooses "New split view with current tab".
*   **Then**: Chrome shows A and B side by side; the panel shows the pair where A was; B's children move to B's old parent. If Chrome refuses, nothing changes.

### CUJ 3: A split made in Chrome

*   **Given**: Chrome 155+, more than 60 000 ms after the browser started; the background may be asleep or awake; the panel may be open or closed.
*   **When**: The user makes a split with Chrome's tab menu, by dragging a tab to the window edge or with the keyboard shortcut, or another extension does.
*   **Then**: The panel shows one split row at the anchor's position, with the anchor chosen by the anchor rule; the joining tab's children move to its old parent, as in CUJ 1. A new tab opened into a split has the higher tab id, so it is always the joining tab.

### CUJ 4: Splits that already exist

*   **Given**: Pairs that are already split when the extension first runs with this feature, at the first start of the background in a browser session, or within 60 000 ms after it (while Chrome restores tabs).
*   **When**: The panel draws the tree.
*   **Then**: Each pair is one split row at the anchor's position. The partner is stored next to the anchor, and the partner's children are stored and drawn under the pair. No other tab changes parent.

### CUJ 5: Reverse position (if Open Question 3 passes)

*   **Given**: A pair A | B; A is the anchor and has tabs nested under the pair.
*   **When**: The user right-clicks either line and chooses "Reverse position".
*   **Then**: Chrome shows B | A; the half that was current is still current; the panel shows the lines in the new order; the anchor, the pair's place and its nested tabs are unchanged. If a step fails, the extension puts back A | B; if that also fails, the two tabs are separated and CUJ 6's outcome applies.

### CUJ 6: Separate split view

*   **Given**: A pair A | B with tabs nested under it.
*   **When**: The user chooses "Separate split view", in the panel or in Chrome.
*   **Then**: Chrome shows two normal tabs; the panel shows two rows at the pair's level, with the nested tabs under the anchor.

### CUJ 7: Close one side

*   **Given**: A pair A | B; A is the anchor and has the pair's nested tabs.
*   **When**: The user closes A with its line's close button, with "Close tab" on A's line, or in Chrome.
*   **Then**: B becomes a single-tab row at the pair's level and gets the nested tabs. Closing B instead leaves A with the nested tabs.

### CUJ 8: Drag and nest a pair

*   **Given**: A pair A | B and other tabs.
*   **When**: The user drags the pair onto another tab, drops a tab onto the pair, or drags the pair into or out of a group.
*   **Then**: The pair moves as one row and stays split in Chrome (Chrome behaviour 6); a tab dropped on it is nested under the pair; a group move puts both halves in or out of the group.

### CUJ 9: Chrome below 155

*   **Given**: Chrome 145–154 (split view without the extension API) or older.
*   **When**: The user uses the panel, including right-clicking tabs.
*   **Then**: No split items appear, no errors are logged, and the panel behaves as it does today.

## Technical Plan (Architecture)

### Rules

1.  The background service worker owns all split state and every split API call. The panel draws pairs and sends three messages.
2.  Split state is derived from Chrome's live tabs plus one stored pair record, never from an event's payload or from memory of earlier events. This makes the result the same whether the worker was awake, asleep or just woken, and whatever events Chrome fires for its own Reverse position.
3.  Split work runs one job at a time on one promise chain, `splitWrite`, the same three-line pattern as `savedGroupsWrite` and `closedWrite`.
4.  In storage, the partner always has the anchor's parent and no children. One function enforces this on every save.
5.  Pair rules are pure functions in `lib/tree-logic.mjs` with Node tests.

### Where the pieces live

```text
 Chrome                       background.js (service worker)                     sidepanel.js (panel)
 ──────                       ──────────────────────────────                     ────────────────────
 onUpdated{splitViewId} ────▶ splitWrite(reconcile) ──┐
 end of initializeTree  ────▶ splitWrite(reconcile) ──┼──▶ reconcileSplits (lib)
 GET_TREE request       ────▶ splitWrite(reconcile) ──┘          │
                                                                 ▼
                              saveTree ──▶ normalizeSplitPairs (lib) ──▶ storage.local
                              buildTreeStructure ──▶ splitRows (lib)
                                    │
                                    ├────────────── GET_TREE reply ─────────────▶ reloadTree
                              notifySidepanel ──────── TAB_MOVED ───────────────▶ reloadTree
                                                                                 right-click menu
 createSplit, unsplit,  ◀──── splitTabs / reverseSplit / separateSplit ◀──────── SPLIT_TABS,
 move, group, update          (jobs on splitWrite)                                REVERSE_SPLIT,
                                                                                  SEPARATE_SPLIT
```

### Data model

| Field | New or existing | Saved | Lifetime | Set by |
| --- | --- | --- | --- | --- |
| `splitViewId` | new | yes, with the whole node, but every decision re-reads it from the live tabs | the tab's life | `initializeTree` pass 1 and `onTabCreated` (from the tab, `?? -1`), `onTabUpdated` |
| `splitPartner` (pair record, on the anchor) | new | yes | while both tabs share a live `splitViewId > -1`; dropped by the reconcile otherwise | the reconcile (found or formed pairs), `splitTabs` (panel splits), `onTabReplaced` (id re-point) |
| `endedSplit` (`{ partnerId, at }`, on the anchor) | new | yes, but ignored after 1 000 ms | 1 000 ms after the reconcile drops the record | the reconcile |
| `parentId`, `children` | existing | yes | unchanged | existing writers; `normalizeSplitPairs` on every save |

Flags: a new `storage.local` key `splitsSeeded` (set after the first reconcile with split support) and the existing `storage.session` key `treeSessionSeen` (set at the first `initializeTree` of a browser session).

No row key or `parentId` is ever anything but a real tab id.

### The reconcile

`reconcileSplits(nodes, liveTabs, { formNew, currentTabId })` (pure) compares stored pair records with the live pairs (live tabs grouped by `splitViewId > -1`, exactly two per id) and returns the records to add and drop and the parent edges to apply:

*   **Record whose two tabs are still a live pair (any id):** keep. This covers the emulated Reverse position, Chrome's own Reverse position, and a worker that slept through either.
*   **Record whose tabs are not a live pair:** drop the record and set `endedSplit` on the anchor. No tab moves: the partner already sits at the anchor's level and the nested tabs are already under the anchor.
*   **Live pair with no record on either tab:** choose the anchor with the anchor rule and add the record. If `formNew`, also return edges moving the joining tab's own children to the joining tab's parent (requester decision 2). `normalizeSplitPairs` then places the joining tab next to the anchor when the tree is saved.

The background runs it as a `splitWrite` job that reads the live tabs (`chrome.tabs.query({})`), applies the result, saves, and sends `TAB_MOVED` if anything changed. It is queued on every `splitViewId` change in `onTabUpdated`, at the end of `initializeTree` (after the buffered events have replayed), and on every `GET_TREE` request, which awaits it and reuses the tabs it already queries in `cleanupStaleTabsFromTree`. Panel operations also run on `splitWrite`, so a reconcile never sees an operation's in-between states: it runs after the operation and sees its result.

### Formed or found

`formNew` is false, so pairs are found rather than formed, when any of these holds: this is the first reconcile after the first `initializeTree` of a browser session (`treeSessionSeen` was not yet set); `splitsSeeded` is not yet set (the first run with split support, including after an update or after Chrome moves from 154 to 155); the restore window is open (within 60 000 ms of a session start, `restoreMatchUntil`). Otherwise it is true. All three signals are in storage or set at startup, so a worker that sleeps and wakes later in the session still forms new splits. A found pair is placed by `normalizeSplitPairs` like a formed one, but the partner's children come with it (they are stored under the anchor), because the extension cannot know what the user did before it saw the pair.

### Anchor rule

`chooseSplitAnchor(a, b, { currentTabId })`, for a live pair without a record:

1.  (Only if Open Question 1 passes.) The half that is the current tab.
2.  The older tab, the lower tab id.

A tab opened into a split always has the higher id, so it is always the joining tab. Panel splits do not use the rule: the action names the anchor. The rule uses no clock and no tree depth, so it gives the same answer awake or asleep and after `onReplaced`.

### Keeping the partner next to the anchor

`saveTree` first applies `normalizeSplitPairs(tabTree)` (pure; returns edges, applied with `linkTreeEdge`). For each valid record: if the anchor is a descendant of its partner, link each of the partner's children to the partner's parent (this lifts the anchor's branch out from under the partner); otherwise link each of the partner's children to the anchor. Then link the partner to the anchor's parent. `wouldCreateCycle` moves into `lib/tree-logic.mjs` and is used here. Every tree write already ends in `saveTree`, so drags (`UPDATE_TREE`, which only sends rows and the partner has none), group moves (the `groupId` branch of `onTabUpdated` un-nests one tab at a time), restore links and `applyTreeEdges` are all normalized without a call at each site. Saved groups, Recently closed and restart restore then read correct parents.

### Ending a split and closing a half

When a split ends (Separate in the panel or in Chrome, a move in Chrome, pinning a half in Chrome), the reconcile drops the record and nothing moves. When the anchor is closed, `onTabRemoved` hands its children to the partner instead of the grandparent: it reads the anchor's `splitPartner`, or its `endedSplit` if less than 1 000 ms old, because Chrome sends "split ended" just before "tab closed" (Chrome behaviour 8) and the reconcile may already have dropped the record. Closing the partner needs nothing: it has no children. A tab closed while the worker is asleep is handled by startup as today (see Risks).

### Operations started from the panel

All three run as `splitWrite` jobs and reply `{ ok: true }` or `{ ok: false }`.

*   **`SPLIT_TABS { anchorId, joinId }`**:
    1.  Read both tabs. Reply `{ ok: false }` unless both exist, are in the same window, are unpinned, are in the same group (or both ungrouped), and neither is split.
    2.  Record the joining tab's index, group and parent.
    3.  If the two are not next to each other, move the joining tab to just after the anchor: index `anchor.index` if it is left of the anchor (Chrome removes it before inserting), `anchor.index + 1` if it is right.
    4.  If the move changed the joining tab's group, put it back (`tabs.group` into the anchor's group, or `tabs.ungroup`); if the groups still differ, go to the failure step.
    5.  Call `createSplit([anchorId, joinId])`.
    6.  On success: write the record, move the joining tab's children to its recorded parent, save (which places the joining tab next to the anchor), make the anchor current so the split is on screen, send `TAB_MOVED`, reply `{ ok: true }`.
    7.  On any failure: move the joining tab back to its recorded index, restore its group, link it back to its recorded parent, save, reply `{ ok: false }`.
*   **`REVERSE_SPLIT { tabId }`** (phase 5, if Open Question 3 passes):
    1.  Find the pair from the record (`tabId` is the anchor or its partner) and read both live tabs; reply `{ ok: false }` unless they share a `splitViewId > -1`.
    2.  Note the left tab L, the right tab R, and which half is current.
    3.  `unsplit`; move L to R's index (L lands after R); `createSplit([L, R])`; make the noted half current again.
    4.  The record is not touched; the queued reconciles see the same two tabs split together and keep it.
    5.  On failure after `unsplit`: move the tabs back to their noted indexes and call `createSplit` again; if that fails, reply `{ ok: false }` and let the reconcile end the split (nothing moves).
*   **`SEPARATE_SPLIT { tabId }`**: `unsplit` the tab's live `splitViewId`. The queued reconcile drops the record.

### Drawing (`buildTreeStructure`)

`buildTreeStructure(liveTabs)` gets the tabs `GET_TREE` already queried. `splitRows(tabTree, liveTabs)` (pure) returns, for each valid record, the anchor, the partner, and the two halves in live left-to-right order. The anchor's row keeps its key, place and sort position and gets `data.split`: the two halves in order, each with `tabId`, `title`, `url`, `favIconUrl`, `audible`, `muted` and `current` (from the live tabs). The row's `data.active` is true when either half is current, and its `title` is both titles joined by " · " for search. The partner gets no row; its children are already under the anchor. The label of an untitled group counts both halves.

### Panel

*   **Detection:** split items appear only when `typeof chrome.tabs.createSplit === 'function'`.
*   **Rendering:** a split row is one outlined box with the two halves side by side and a thin divider between them; each half has its own favicon, title (cut with an ellipsis when it doesn't fit), audio icon and close button. The current half's line has the current-line style; the other line has the on-screen style while its partner is current.
*   **Lookups:** a map from each half's tab id to its row key, rebuilt right after the tree's rows are replaced and before the current tab is highlighted, lets updates and highlighting find the partner.
*   **Clicks:** a click on a line makes that line's tab current; a click on the expander or outside both lines behaves as on any row; Ctrl/Cmd and Shift clicks select the whole row.
*   **Search:** a split row matches if either half matches; Enter opens the half that matched. The pair is one stop for the arrow keys.
*   **Menu:** see the table in the Detailed Implementation Plan. Every action that collects a row's tabs (drag, close with children, close others, add to group, auto-organize, counts) includes both halves.

## Alternatives Considered

### Alternative A: A separate "pair" node in the tree

*   **Pros**: The pair is one object with its own children; drawing it as a container is direct.
*   **Cons**: Every row key and `parentId` in the extension is a numeric tab id. `updateTreeFromStructure` runs `parseInt` on every key after each drag, and saved groups, restart restore and Recently closed drop parents that are not tabs, so tabs nested under a pair would be lost on the first drag or restart. About 20 places in the panel check `isGroup` or parse keys and would need a third node kind.
*   **Reason for Rejection**: It breaks the existing storage, drag and restore paths, which all assume real tab ids.

### Alternative B: Two ordinary rows joined only by styling

*   **Pros**: No change to how rows are built.
*   **Cons**: Siblings are sorted newest first by tab id, so any tab whose id falls between the halves is drawn between them; search can hide one half; a drop can land between them; one outline cannot be drawn across two Fancytree rows.
*   **Reason for Rejection**: The pair would not stay together on screen.

### Alternative C: Partner stored as the anchor's child

*   **Pros**: Drag, grouping and close-with-children would carry the partner through existing subtree code.
*   **Cons**: Group changes made in Chrome arrive one tab at a time and the `groupId` branch un-nests a child whose parent is not yet in the same group, so a pair joining a group in Chrome would come apart in the tree; Recently closed and restart restore would bring the partner back as a real child of the anchor.
*   **Reason for Rejection**: Chrome-side group changes and the restore paths would separate the pair in the tree.

### Alternative D: Badge only

*   **Pros**: About 15 lines: store `splitViewId` and show a split icon on both rows.
*   **Cons**: The halves stay scattered, which is the problem the feature fixes; no create or manage actions.
*   **Reason for Rejection**: Misses the main goal.

### Alternative E: Show-only first release

*   **Pros**: Never calls the split API, so it cannot separate a split.
*   **Cons**: The requester asked for create and manage actions in the panel.
*   **Reason for Rejection**: Requester decision 4. The phases still deliver show-only first (phase 2), so it is a checkpoint rather than a release.

### Alternative F: Per-event handling with a short-lived intent

*   **Pros**: Reacts directly to each `onUpdated`; an intent record lets operations mark their own events.
*   **Cons**: An operation's own events are queued behind it and run after its intent is cleared, so Reverse position re-forms the pair and can move its nested tabs; events replayed after the worker wakes carry the state after the change, so "split ended" has no old id; results differed depending on whether the worker was awake.
*   **Reason for Rejection**: Replaced by the reconcile, which reads live state and keeps a record keyed by tab ids.

### Alternative G: Anchor by "the half that was current just before the split", or by tree depth

*   **Pros**: Close to the requester's "first tab" wording.
*   **Cons**: The worker keeps no history of the current tab and sleeps after about 30 000 ms idle; several of Chrome's split actions make a new tab current first; a depth rule can make a new tab the anchor.
*   **Reason for Rejection**: The older-tab rule gives one answer in every worker state; the current-half step is added only if Open Question 1 shows it is reliable.

### Alternative H: Run split operations from the panel

*   **Pros**: No new background messages.
*   **Cons**: Closing the panel stops a multi-step operation halfway; the panel's tree copy can be out of date; the background could not tell the operation's events from the user's.
*   **Reason for Rejection**: Operations must survive the panel closing and be ordered with the reconcile.

### Alternative I: Prepare tabs from different groups automatically

*   **Pros**: Splitting would be offered for any two tabs.
*   **Cons**: Moving the joining tab into the anchor's group un-nests it under the `groupId` rule; if it was the last tab in its group, Chrome deletes the group and the extension saves an unwanted Saved groups entry.
*   **Reason for Rejection**: Splitting is offered only for tabs already in the same group state; Chrome's own menu covers the rest.

### Alternative J: `minimum_chrome_version: 155` in the manifest

*   **Pros**: No feature detection.
*   **Cons**: Users below 155 would stop receiving updates and new installs below 155 would be blocked.
*   **Reason for Rejection**: Feature detection is a few checks and keeps every user current.

### Alternative K: Leave Reverse position to Chrome's own menu

*   **Pros**: Avoids the only operation that briefly separates a split and changes its id.
*   **Cons**: The requester asked for it in the panel.
*   **Decision**: Kept conditionally: built last (phase 5) and cut if Open Question 3 shows a visible glitch.

## Risks & Mitigations

| Risk | Trigger | What the user sees | Mitigation |
| --- | --- | --- | --- |
| Reverse position interrupted | Browser quits or a call fails between `unsplit` and the second `createSplit` | The two tabs are separated | The handler tries to restore the original order; otherwise the reconcile ends the split and nothing moves. Accepted. |
| Split made right after browser start is found, not formed | A split made within 60 000 ms of a session start | The joining tab's children come into the pair instead of staying behind | Accepted; the restore window is needed to keep restored pairs from being re-formed. |
| Chrome's own multi-step actions | Chrome briefly ends and re-creates a split (for example its own Reverse position) | At most, the row re-sorts among its siblings | The reconcile runs on the final live state and keeps the record while the same two tabs are split. |
| Another extension changes splits or moves tabs | Third-party calls | Same as if the user did it in Chrome | Treated as a user action. Accepted. |
| Drag from an out-of-date panel tree | A drag sent before the panel's reload after a split | The joining tab's children may end up under the pair | `normalizeSplitPairs` keeps the pair intact. Accepted. |
| Tab closed while the worker sleeps | Closing a parent tab when the background is asleep | Its children go to the top level | Existing behaviour for every tab (`initializeTree` pass 2). Accepted; a fix for all tabs would be a separate change. |
| Pin copy lands between pinned split halves | Keep pinned tabs creates a pin copy at a fixed index next to a pinned split made in Chrome | The pinned split separates | Pinned splits are out of scope. Accepted. |
| Chrome changes the split API | A later Chrome version | Split features may stop working | Feature detection; the reconcile drops records it cannot match, so the tree stays intact. |
| Messages from other pages | A page sends `SPLIT_TABS` and so on | None | Only extension pages can message the background (no `externally_connectable`), the same as every existing message. Accepted. |

## Non-Functional Requirements

*   **Permissions & privacy:** none added; the split API needs no permission. No data leaves the browser.
*   **Performance:** each split change adds one `tabs.query({})` and one full-tree `storage.local` write (the reconcile), on top of the write `onTabUpdated` already makes for the same event. `GET_TREE` adds no query (it reuses `cleanupStaleTabsFromTree`'s). `normalizeSplitPairs` is one pass over the records on each save.
*   **Compatibility & rollback:** no `minimum_chrome_version`. On Chrome below 155 every check reads "not split" and the split items are hidden. Downgrading to 1.5 ignores the new fields and draws both halves as ordinary rows; nothing is lost.

--------------------------------------------------------------------------------

### Additional Resources

*   Chrome documentation linked under "Chrome behaviour this design relies on".
*   Local research notes with the raw experiment results: `tasks/split-view-research.md` (not committed).

### Future Improvements

*   "Add tab to new split view" from the panel (`tabs.create({ splitWithTabId })`) and "Open link in split view" for bookmarks.
*   Splitting tabs from different groups.
*   Pinned splits in the pinned strip (joined pills, a drag that keeps the split).
*   Recreating splits from Recently closed and Saved groups.
*   Linking a closed parent's children to their grandparent when the tab closed while the worker slept, for all tabs.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Phases

Each phase leaves the extension working and is checked before the next starts.

1.  **Pure functions and tests** (`lib/tree-logic.mjs`, `tasks/test-tree-logic.mjs`). Exit: `node tasks/test-tree-logic.mjs` passes, old and new tests.
2.  **Background state and drawing, show-only** (`background.js`). Exit: in the test browser, pairs made with `chrome.tabs.createSplit` from a page and existing pairs draw as one row; scripted checks S1–S6 pass; no menu items yet.
3.  **Panel rendering, clicks, search, current state, CSS** (`sidepanel.js`, `sidepanel.css`). Exit: scripted checks S7–S9 pass; screenshots in light, dark and auto look right.
4.  **`SPLIT_TABS`, `SEPARATE_SPLIT` and the menu table.** Exit: scripted checks S10–S16 pass.
5.  **`REVERSE_SPLIT`**, only after Open Question 3 passes. Exit: S17 passes. If cut: no menu item, message, handler or check for it.

### Target Files to Create/Modify

#### 1. `lib/tree-logic.mjs` (Modify)

*   **Type / Scope**: Pure functions shared by the background and the tests. Inputs are a `Map` of tab id → node (`nodes`) and an array of live tabs (`liveTabs`, objects with `id`, `index`, `active`, `splitViewId`); outputs are arrays.
*   **Proposed Changes**:
    *   `wouldCreateCycle(nodes, tabId, parentId)`: moved from `background.js` unchanged apart from taking `nodes`.
    *   `livePairs(liveTabs)` → `[{ splitViewId, left, right }]`: tabs grouped by `splitViewId > -1`; ids without exactly two tabs ignored; left and right by `index`.
    *   `chooseSplitAnchor(a, b, { currentTabId })` → tab id: the step from Open Question 1 if enabled (a module constant `ANCHOR_PREFERS_CURRENT`, false until the test passes), then the lower tab id.
    *   `reconcileSplits(nodes, liveTabs, { formNew, currentTabId })` → `{ keep: [anchorId], add: [{ anchorId, partnerId }], drop: [anchorId], edges: [{ tabId, parentId }] }`, as described in "The reconcile". The forming edges move each child of the joining tab to the joining tab's parent.
    *   `normalizeSplitPairs(nodes)` → `[{ tabId, parentId }]`: for each anchor whose record names a partner that exists: if the anchor is a descendant of the partner, edges moving each child of the partner to the partner's parent; otherwise edges moving each child of the partner under the anchor; then an edge putting the partner at the anchor's resulting parent. Edges are computed on a copy, so the input is not modified.
    *   `splitRows(nodes, liveTabs)` → `[{ anchorId, partnerId, left, right }]` for every anchor whose record matches a live pair.

#### 2. `tasks/test-tree-logic.mjs` (Modify; gitignored)

*   **Type / Scope**: Node test script, `node tasks/test-tree-logic.mjs`. Its `eq` compares with `JSON.stringify`, so every new function returns arrays.
*   **Proposed Changes**: Tests with expected outputs written out:
    *   `livePairs`: two tabs with one id → one pair, left by index; three tabs with one id → none; `-1` and missing ids → none.
    *   `chooseSplitAnchor`: lower id wins; with `ANCHOR_PREFERS_CURRENT` the current tab wins.
    *   `reconcileSplits`: record + live pair → keep; record + no live pair → drop; record + same tabs with a new id → keep; live pair without record and `formNew` → add plus edges moving the joining tab's children to its parent; same with `formNew: false` → add, no edges.
    *   `normalizeSplitPairs`: partner under another parent → edge to the anchor's parent; partner with children → edges to the anchor; anchor is the partner's direct child → the partner's children (the anchor included) move to the partner's parent, then the partner is placed beside the anchor; anchor is the partner's grandchild (partner → C → anchor) → C moves to the partner's parent, the anchor stays under C, and the partner moves under C beside it, with no cycle.
    *   `splitRows`: one row per valid record, halves in live order; a record whose tabs are not split → no row.

#### 3. `background.js` (Modify)

*   **Type / Scope**: Service worker.
*   **Proposed Changes**:
    *   Import the new functions; remove the local `wouldCreateCycle` and call the lib one with `tabTree`.
    *   **Node fields:** `initializeTree` pass 1 adds `splitViewId: tab.splitViewId ?? -1` and copies `splitPartner` and `endedSplit` from the stored node; `onTabCreated` step 1 adds `splitViewId: tab.splitViewId ?? -1`.
    *   **`saveTree`:** before writing, apply `normalizeSplitPairs(tabTree)` with `linkTreeEdge`.
    *   **`splitWrite(fn)`:** the same three-line chain as `savedGroupsWrite`.
    *   **`runSplitReconcile(liveTabs?)`:** queries the tabs if none are given; computes `formNew` (see "Formed or found"; `splitAdoptOnce` is a module flag set by `initializeTree` when `treeSessionSeen` was absent, cleared after the first reconcile); computes `currentTabId` per window from the live tabs; calls `reconcileSplits`; sets and deletes `splitPartner`, sets `endedSplit = { partnerId, at: Date.now() }` on dropped anchors, applies the edges with `applyTreeEdges` (which saves); sets `splitsSeeded` if the API exists; sends `TAB_MOVED` if anything changed.
    *   **Triggers:** `onTabUpdated` gets a branch for `changeInfo.splitViewId !== undefined` that stores the new value and queues `splitWrite(() => runSplitReconcile())`; the existing save and `TAB_UPDATED` stay. `initializeTree` queues it after the replay loop. `GET_TREE` awaits `splitWrite(() => runSplitReconcile(tabs))` with the tabs returned by `cleanupStaleTabsFromTree` (changed to return them), then calls `buildTreeStructure(tabs)`.
    *   **`onTabCreated` step 3:** when the node is already split by then (`splitViewId > -1`), keep its `parentId` as set and skip both the guessed parent and the group override.
    *   **`onTabRemoved`:** heir = the tab named by `node.splitPartner`, else by `node.endedSplit` if `Date.now() - at < 1000`, if that tab still exists; the closed tab's children go to the heir instead of the grandparent.
    *   **`onTabReplaced`:** also re-point any `splitPartner` or `endedSplit.partnerId` equal to the removed id.
    *   **`syncPinOrder`:** skip pinned copies whose tab has `splitViewId > -1`.
    *   **Messages** (each on `splitWrite`, each replying `{ ok }`): `SPLIT_TABS`, `REVERSE_SPLIT`, `SEPARATE_SPLIT`, with the steps in "Operations started from the panel".
    *   **`buildTreeStructure(liveTabs)`:** uses `splitRows` to add `data.split` to anchor rows, set the row's `data.active` and joined `title`, skip partners, and count both halves in untitled group labels.

#### 4. `sidepanel/sidepanel.js` (Modify)

*   **Type / Scope**: Panel UI.
*   **Proposed Changes**:
    *   `SPLIT_API = typeof chrome.tabs.createSplit === 'function'`.
    *   `splitRowOf` (tab id → row key) and `rowKeyFor(tabId)`; rebuilt in `initTree` after the tree is created and in `reloadTree` right after `addChildren`, before `updateActiveTab`.
    *   `rowTabIds(node)`: both halves for a split row, `[parseInt(node.key)]` for a single-tab row, `[]` for a group. Used by `collectAllTabIdsFromNode`, the drag helper `getAllTabsFromNode` (the partner gets the same source group), the `collectAllTabIds` helper inside `closeWithChildren`, the multi-select `close` action, and the counts in multi-select labels. `captureTreeEdges` adds both halves to its set and emits the partner with the anchor's parent.
    *   `enhanceTitle`: for `data.split`, add class `split-row` to the row and build `.split-pair` with two `.split-line[data-tab-id]` children (favicon from `createFaviconElement({ data: half, title: half.title })`, `.tab-title-text`, audio icon, `.tab-close` sending `CLOSE_TAB` for that half). The current half's line gets `current`; the other line gets `on-screen` when its partner is current.
    *   `click`: for a split row without Ctrl/Cmd/Shift, if `data.targetType === 'expander'` or no `.split-line` is under the pointer, fall through to the normal handling; otherwise send `ACTIVATE_TAB` for the line's tab, `clearSelection()`, set `lastClickedNode = node`, and return false.
    *   `openNode`: for a split row, activate `data.openTabId` if set, else the left half.
    *   `makeSearchMatcher`: a split row matches if either half's title or URL matches; set `data.openTabId` to the first matching half, delete it when the row does not match. `clearSearch` deletes `openTabId` on all rows.
    *   `updateNode(tabId, …)`: find the row with `rowKeyFor`; for a split row update that half in `data.split` and call `node.renderTitle()`.
    *   `updateActiveTab(tabId)`: use `rowKeyFor` in the early-return check, in the visit, and in the final pinned-tab fallback; on split rows set each half's `current` and re-render the rows whose current half changed.
    *   Context menu: when the right-clicked row is a split row, capture `context.lineTabId` from the `.split-line` under the pointer (left half if none). Items per the table below; `handleMenuAction` handles `splitSelected`, `splitWithCurrent`, `reverseSplit`, `separateSplit`, `closeTab`, and the split-row variants of `duplicate`, `toggleMute`, `closeWithChildren`, `closeOthers`, `createGroup`.

| Context | Item | Shown when | Action |
| --- | --- | --- | --- |
| Two rows selected | New split view | `SPLIT_API`; both are single-tab rows; same `groupId` | `SPLIT_TABS { anchorId: first selected, joinId: second }` |
| Single-tab row | New split view with current tab | `SPLIT_API`; the row is not the current tab; the current tab is a single-tab row in this tree (so not pinned, not split) with the same `groupId` (from `tree.getActiveNode()`) | `SPLIT_TABS { anchorId: current tab, joinId: this row }` |
| Split row | Reverse position | phase 5 only | `REVERSE_SPLIT { tabId: lineTabId }` |
| Split row | Separate split view | always | `SEPARATE_SPLIT { tabId: lineTabId }` |
| Split row | Close tab | always | close `lineTabId` only |
| Split row | Close tab with children | always | close both halves and every row under the pair |
| Split row | Close other tabs | always | close every unpinned tab in the window except both halves and the rows under the pair |
| Split row | Mute tab / Unmute tab | the line's half is audible | toggle that half; label from that half's `muted` |
| Split row | Duplicate tab | always | `tabs.create({ url: half.url, index: right.index + 1, windowId, active: false })` (index from `chrome.tabs.get`), then `tabs.group` into the anchor's group if it has one, then `SET_TAB_PARENT` to the anchor |
| Split row | Add to new group | always | both halves and the rows under the pair |
| Split row | Pin tab | never (requester decision 6) | none |

#### 5. `sidepanel/sidepanel.css` (Modify)

*   **Type / Scope**: Styles, in the base rules and the light, dark and auto theme blocks.
*   **Proposed Changes**:
    *   `.fancytree-container span.fancytree-node.split-row span.fancytree-title`: `height: auto`, and transparent background for the row-level current, Fancytree-active, selected and hover states, with `!important` where the existing rule uses it (the existing rules are `.fancytree-container span.fancytree-title`, `.active-tab .fancytree-title`, `.fancytree-active .fancytree-title`, `.multi-selected .fancytree-title`, and the theme `.active-tab .tab-title-text` and hover rules).
    *   `.split-pair`: column layout, `1px solid var(--sys-color-outline-variant)` border, `var(--sys-shape-corner)` radius.
    *   `.split-line`: row layout matching a tab row (`min-height: var(--row-height)`, same padding and gap); line hover uses the same background variables as the tree's row hover; its `.tab-close` appears on line hover only.
    *   `.split-line.current`: the colours the active tab row uses. `.split-line.on-screen`: `var(--sys-color-surface-hover)` background, normal weight.
    *   `.split-row.forced-drop-over .split-pair`: the existing drop-ring colour around the whole pair.

#### 6. `tasks/split-view-research.md` (Modify; gitignored)

*   **Type / Scope**: Research notes.
*   **Proposed Changes**: Record the manual results for Open Questions 1–5 with the Chrome version.

#### 7. `tasks/split-view-qa.md` (Create; gitignored)

*   **Type / Scope**: Manual QA checklist for real Chrome.
*   **Proposed Changes**: The manual checks below, one checkbox each with its pass result, plus Open Questions 1–5.

#### 8. `FEATURES_DOCUMENTATION.md`, `ROADMAP.md` (Modify; gitignored)

*   **Type / Scope**: Local release notes.
*   **Proposed Changes**: After the feature commit, add it to the v1.6.0 in-progress lists, noting "split view needs Chrome 155+". The README's What's New and `STORE_DESCRIPTION.md` are written only in the release commit, as ROADMAP.md's "In Progress" section requires.

`manifest.json` does not change.

### Verification Plan

*   **Unit tests:** `node tasks/test-tree-logic.mjs`, all old and new tests passing.
*   **Scripted checks** in the test browser. Each is a console snippet run in the panel page (`chrome-extension://<id>/sidepanel/sidepanel.html`) that sets up tabs with `chrome.tabs.create`, acts, waits 800 ms, and compares `chrome.storage.local.get('tabTree')` parents and the panel's rows with the expected values:
    *   S1 Pair made with `chrome.tabs.createSplit` from the page, joining tab with a child: one row at the anchor's place; the child is under the joining tab's old parent.
    *   S2 Pair made with `tabs.create({ splitWithTabId })`: the new tab is the partner.
    *   S3 Separate with `tabs.unsplit`: two rows at the pair's level; nested tabs under the anchor.
    *   S4 Close the anchor: the partner is a single-tab row with the nested tabs. Close the partner: the anchor keeps them.
    *   S5 Worker stopped (`chrome://serviceworker-internals`, Stop) then `tabs.unsplit`, and separately then `createSplit`: same results as S3 and S1.
    *   S6 Extension reloaded with a pair open: found, not formed (children come with the partner), and the reload changes nothing else.
    *   S7 Panel: the split row has two halves side by side in live order; clicking each line makes it current; the line styles follow; the expander collapses and expands the pair.
    *   S8 Search matching only the partner shows the row; Enter makes the partner current; clearing search removes `openTabId`.
    *   S9 Drag the pair (send `UPDATE_TREE` as the panel does) under another tab, then Separate: the partner's stored parent equals the anchor's.
    *   S10 `SPLIT_TABS` for two adjacent tabs; S11 for two far-apart tabs; S12 for tabs in the same group with the joining tab at the group's edge (group restored).
    *   S13 `SPLIT_TABS` refused (tabs in different groups): the tree and Chrome's tab order unchanged, `{ ok: false }`.
    *   S14 Menu items shown per the table, including no Pin on split rows and no split items when `SPLIT_API` is false.
    *   S15 Duplicate on a split line with the pair at the end of a group: the split survives, the copy is in the group and under the pair.
    *   S16 Close tab, Close tab with children and Close other tabs on a split line close exactly the tabs in the table.
    *   S17 (phase 5) `REVERSE_SPLIT` with an anchor that has nested tabs and the higher tab id: sides reversed, anchor and nested tabs unchanged, the current half still current.
*   **Manual checks in real Chrome** (the requester), each with its pass result:
    *   Clicking each line makes that tab current in Chrome.
    *   A line's close button closes only that half; the other becomes a single-tab row with the nested tabs.
    *   Dragging a pair with the mouse onto a tab and into a group moves it as one row and Chrome still shows it split.
    *   Chrome's own "New split view with current tab", drag to the window edge and Cmd+Option+N each produce one split row (and answer Open Question 1).
    *   Chrome's own Reverse position redraws the lines in the new order with the same anchor.
    *   Open Questions 2–5 as written.
*   **Static checks:** review every `tabs.move` call site (allowed: `splitTabs`, `reverseSplit`, the pinned-pill drag, `syncPinOrder` which skips split tabs); every `splitViewId` comparison is `> -1` or `=== -1` against a value already defaulted with `?? -1`; `git diff v1.5.0 -- manifest.json` is empty.

--------------------------------------------------------------------------------

<!-- Provenance: Indicates initial structural drafting via EGM. -->

*Drafted with EGM*
