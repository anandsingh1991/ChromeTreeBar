// Builds the scene the compose pages render: a window of tabs, groups, pins and nesting, plus
// bookmarks and saved groups. Run it in a throwaway Chrome profile: it changes bookmarks,
// saved groups and settings.
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (line) => { document.getElementById('log').textContent += `${line}\n`; };

async function buildScene() {
  // Pins are kept off so the scene's pinned tabs don't spread to the window this page is in.
  await chrome.storage.local.set({ theme: 'light', panelColor: 'default', persistentPinsEnabled: false });
  const { composeSceneWindow } = await chrome.storage.local.get('composeSceneWindow');
  if (composeSceneWindow) await chrome.windows.remove(composeSceneWindow).catch(() => {});

  const win = await chrome.windows.create({ url: 'https://www.youtube.com/', focused: false, width: 1280, height: 800 });
  const windowId = win.id;
  await chrome.tabs.update(win.tabs[0].id, { pinned: true });
  for (const url of ['https://github.com/', 'https://www.figma.com/', 'https://slack.com/', 'https://www.notion.com/', 'https://open.spotify.com/']) {
    await chrome.tabs.create({ windowId, url, active: false, pinned: true });
  }

  const open = async (url) => {
    const tab = await chrome.tabs.create({ windowId, url, active: false });
    await wait(250);
    return tab;
  };
  const group = async (tabs, title, color, collapsed = false) => {
    const groupId = await chrome.tabs.group({ tabIds: tabs.map((t) => t.id), createProperties: { windowId } });
    await chrome.tabGroups.update(groupId, { title, color, collapsed });
  };

  await group([await open('https://linear.app/'), await open('https://github.com/facebook/react/pulls')], 'Sprint 42', 'blue');
  await group([await open('https://www.figma.com/community'), await open('https://dribbble.com/')], 'Design review', 'purple', true);
  const tree = await open('https://en.wikipedia.org/wiki/Tree_(abstract_data_type)');
  const binary = await open('https://en.wikipedia.org/wiki/Binary_tree');
  const bTree = await open('https://en.wikipedia.org/wiki/B-tree');
  const learn = await open('https://react.dev/learn');
  const useState = await open('https://react.dev/reference/react/useState');
  const useEffect = await open('https://react.dev/reference/react/useEffect');

  // tabs.create's opener isn't in the onCreated event, so nest the way a drag does.
  for (const [child, parent] of [[binary, tree], [bTree, binary], [useState, learn], [useEffect, learn]]) {
    await chrome.runtime.sendMessage({ type: 'SET_TAB_PARENT', tabId: child.id, parentId: parent.id });
  }
  await chrome.tabs.update(useState.id, { active: true });
  await chrome.storage.local.set({ composeSceneWindow: windowId });
  log(`Scene window ${windowId}`);
}

async function addBookmarks() {
  const [root] = await chrome.bookmarks.getTree();
  const [bar, other] = root.children;
  const folder = async (parentId, title) =>
    (await chrome.bookmarks.getChildren(parentId)).find((b) => b.title === title && !b.url)
    || chrome.bookmarks.create({ parentId, title });
  const add = async (parentId, title, url) => {
    if (!(await chrome.bookmarks.getChildren(parentId)).some((b) => b.url === url)) {
      await chrome.bookmarks.create({ parentId, title, url });
    }
  };
  const dev = await folder(bar.id, 'Dev');
  await add(dev.id, 'MDN Web Docs', 'https://developer.mozilla.org/');
  const frontend = await folder(dev.id, 'Frontend');
  await add(frontend.id, 'Thinking in React', 'https://react.dev/learn/thinking-in-react');
  await add(frontend.id, 'React Native · Learn once, write anywhere', 'https://reactnative.dev/');
  const reading = await folder(other.id, 'Reading');
  await add(reading.id, 'Overreacted — A blog by Dan Abramov', 'https://overreacted.io/');
  log('Bookmarks added');
}

async function addSavedGroups() {
  const now = Date.now(), hour = 3600e3, day = 24 * hour;
  const saved = (id, name, color, ago, count) => ({
    id: `${now - ago}-${id}`, name, color, created: now - ago - day, lastUsed: now - ago,
    tabs: Array.from({ length: count }, (_, i) => ({ title: `${name} ${i + 1}`, url: `https://example.com/${id}/${i}`, tempId: `t${i}`, parentTempId: null })),
  });
  await chrome.storage.local.set({ savedGroups: [
    saved(1, 'Q4 planning', 'green', 2 * hour, 5),
    saved(2, 'Trip to Lisbon', 'orange', day + 3 * hour, 4),
    saved(3, 'Design system', 'pink', 3 * day, 3),
    saved(4, 'Hiring loop', 'cyan', 8 * day, 2),
  ] });
  log('Saved groups added');
}

await buildScene();
await addBookmarks();
await addSavedGroups();
log('Done. Capture the useState tab as raw/page-usestate.png (see README.md).');
