// The search box Alt+S shows when the panel can't take keyboard focus: in a frame on the page
// (see page-search-inject.js) or, on pages Chrome keeps extensions out of, as the toolbar icon's
// popup. It only forwards what's typed: the panel in the same window does the matching,
// highlighting and opening, so results are exactly those of the panel's own search.
const input = document.getElementById('search-input');
const inPopup = new URLSearchParams(location.search).has('popup');
document.documentElement.classList.toggle('in-popup', inPopup);
const windowId = chrome.windows.getCurrent().then(win => win.id);

chrome.storage.local.get(['theme', 'panelColor']).then(({ theme = 'auto', panelColor = 'default' }) => {
  document.body.classList.add(`theme-${theme}`);
  // Default is the base palette in sidepanel.css, so it adds no class.
  if (panelColor !== 'default') document.body.classList.add(`color-${panelColor}`);
});

// Resolves once the message is sent, so closing the box after it can't drop the message.
async function send(action, extra) {
  // The service worker receives this too and never answers, so the promise can reject.
  chrome.runtime.sendMessage({ type: 'PAGE_SEARCH', action, windowId: await windowId, ...extra }).catch(() => {});
}

let boxClosed = false;
function closeBox(restoreFocus) {
  boxClosed = true;
  if (inPopup) window.close();
  else parent.postMessage({ chromeTreeBarPageSearch: 'close', restoreFocus }, '*');
}

input.addEventListener('input', () => send('query', { query: input.value }));

input.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    send('move', { delta: e.key === 'ArrowDown' ? 1 : -1 });
  } else if (e.key === 'Enter') {
    // Empty is the same as Esc: it mustn't open a result of a query typed earlier in the panel.
    send(input.value.trim() ? 'open' : 'cancel').then(() => closeBox(true));
  } else if (e.key === 'Escape') {
    send('cancel').then(() => closeBox(true));
  }
});

input.focus();

// Every Alt+S focuses the frame again; select so typing replaces the last query.
window.addEventListener('focus', () => {
  input.focus();
  input.select();
});

// Clicking the page or the panel closes the box but leaves the panel's results showing.
window.addEventListener('blur', () => {
  if (boxClosed) return;
  send('close').then(() => closeBox(false));
});
