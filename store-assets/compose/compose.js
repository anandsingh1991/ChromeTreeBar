// Builds store and README images from the real side panel: each panel is sidepanel.html in an
// iframe, pointed at the scene window that the README's setup script opens, so the images are
// live renders of the current UI rather than mock-ups. Pages call done() when they are ready.

const PANEL_COLORS = ['grey-default', 'blue', 'cool-grey', 'grey', 'aqua', 'green', 'viridian', 'citron',
  'orange', 'apricot', 'rose', 'pink', 'fuchsia', 'violet'];

export const PANEL_WIDTH = 360;
// CSS width the page captures were taken at (store-assets/raw/page-*.png).
const PAGE_WIDTH = 1100;
// Tab strip + toolbar + side panel header, in compose.css.
const FRAME_HEIGHT = 124;

export const favicon = (url) => `/_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`;
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function sceneWindowId() {
  const { composeSceneWindow } = await chrome.storage.local.get('composeSceneWindow');
  if (!composeSceneWindow) throw new Error('No scene window: run the setup script in store-assets/README.md');
  return composeSceneWindow;
}

function applyLook(doc, theme, color) {
  doc.body.classList.remove('theme-light', 'theme-dark', 'theme-auto', ...PANEL_COLORS.map((c) => `color-${c}`));
  doc.body.classList.add(`theme-${theme}`);
  if (color !== 'default') doc.body.classList.add(`color-${color}`);
}

/**
 * Mounts a panel in `host`, `width` x `height` CSS px before scaling.
 * @returns {Promise<{win: Window, doc: Document, $: Function}>}
 */
export async function mountPanel(host, { width = 360, height, scale = 1, theme = 'light', color = 'default' }) {
  const sceneWindow = await sceneWindowId();
  const frame = document.createElement('iframe');
  frame.src = '/sidepanel/sidepanel.html';
  Object.assign(frame.style, { width: `${width}px`, height: `${height}px`, transform: `scale(${scale})` });
  Object.assign(host.style, { width: `${width * scale}px`, height: `${height * scale}px` });
  host.appendChild(frame);
  await new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));

  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  // Every panel query for "its" window goes through getCurrent, so this shows the scene window.
  win.chrome.windows.getCurrent = () => chrome.windows.get(sceneWindow);
  // Let the panel's own storage reads land first, or they would undo the look set here.
  await wait(400);
  applyLook(doc, theme, color);
  // Off in the scene profile so pinning there doesn't spread to other windows; on by default.
  doc.getElementById('toggle-persistent-pins').checked = true;
  return { win, doc, $: win.$ };
}

// Redraws every mounted panel; TAB_MOVED makes a panel reload its tree and pinned strip.
export async function refreshPanels(panels) {
  chrome.runtime.sendMessage({ type: 'TAB_MOVED' }).catch(() => {});
  await wait(1200);
  panels.forEach(({ doc }) => doc.getElementById('search-input').blur());
}

export function setLook(panel, { theme = 'light', color = 'default' }) {
  applyLook(panel.doc, theme, color);
}

/**
 * A plain browser window with the side panel docked on the left. Returns the panel host and
 * the page element so a page can add to them.
 */
export function browserWindow(parent, { x, y, w, h, scale = 1, tabs, url, pageImage, pageShift = 0 }) {
  const el = document.createElement('div');
  el.className = 'browser';
  // w and h are canvas pixels; the window is laid out at natural size and scaled as a whole.
  Object.assign(el.style, {
    left: `${x}px`, top: `${y}px`, width: `${w / scale}px`, height: `${h / scale}px`,
    transform: `scale(${scale})`, transformOrigin: '0 0',
  });
  el.innerHTML = `
    <div class="tabstrip">
      <div class="lights"><i></i><i></i><i></i></div>
      ${tabs.map((t) => `<div class="btab${t.active ? ' active' : ''}"><img src="${favicon(t.url)}"><span>${t.title}</span></div>`).join('')}
    </div>
    <div class="toolbar">
      <span class="mi">arrow_back</span><span class="mi">arrow_forward</span><span class="mi">refresh</span>
      <div class="omnibox"><span class="mi">tune</span>${url}</div>
      <div class="ext-btn"><img src="/icons/icon48.png"></div>
    </div>
    <div class="viewport">
      <div class="sidepanel" style="width:${PANEL_WIDTH}px">
        <div class="sp-header"><img src="/icons/icon48.png">ChromeTreeBar<span class="grow"></span><span class="mi">push_pin</span><span class="mi">close</span></div>
        <div class="panel-host"></div>
      </div>
      <div class="page">${pageImage ? `<img src="${pageImage}" style="width:${PAGE_WIDTH}px;margin-left:${-pageShift}px">` : ''}</div>
    </div>`;
  parent.appendChild(el);
  return {
    el, panelHost: el.querySelector('.panel-host'), page: el.querySelector('.page'),
    panelHeight: h / scale - FRAME_HEIGHT,
  };
}

export function done() {
  document.title = 'ready';
}
