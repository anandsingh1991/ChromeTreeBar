// Content script, injected into the active page by the panel when Alt+S can't focus the panel
// (Chrome never moves keyboard focus into an already-open side panel). It only hosts
// page-search.html: an extension frame, so the page can't read what's typed and its own key
// shortcuts don't fire. Injected again on every Alt+S, so it must be safe to run twice.
(() => {
  const existing = globalThis.chromeTreeBarPageSearch;
  if (existing && existing.host.isConnected) {
    existing.frame.contentWindow.focus();
    return;
  }

  const previousFocus = document.activeElement;
  const host = document.createElement('div');
  host.style.cssText = 'all: initial !important; position: fixed !important; top: 0 !important; '
    + 'left: 50% !important; transform: translateX(-50%) !important; z-index: 2147483647 !important;';
  // Closed, so page scripts and styles can't reach the frame.
  const shadow = host.attachShadow({ mode: 'closed' });
  const frame = document.createElement('iframe');
  frame.src = chrome.runtime.getURL('sidepanel/page-search.html');
  // color-scheme must match the frame document's, or Chrome paints the frame opaque.
  frame.style.cssText = 'display: block; width: min(472px, 100vw); height: 72px; border: 0; '
    + 'background: transparent; color-scheme: normal;';
  shadow.append(frame);

  function onMessage(event) {
    if (event.source !== frame.contentWindow || event.data?.chromeTreeBarPageSearch !== 'close') return;
    window.removeEventListener('message', onMessage);
    host.remove();
    globalThis.chromeTreeBarPageSearch = null;
    if (event.data.restoreFocus) previousFocus?.focus?.();
  }
  window.addEventListener('message', onMessage);
  frame.addEventListener('load', () => frame.contentWindow.focus(), { once: true });

  document.documentElement.append(host);
  globalThis.chromeTreeBarPageSearch = { host, frame };
})();
