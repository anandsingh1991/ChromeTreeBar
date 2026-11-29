// Per-image setup; each compose page names its image in <body data-shot>.
import { mountPanel, refreshPanels, browserWindow, done, wait } from './compose.js';

const canvas = document.getElementById('c');
const PAGE = '../raw/page-usestate.png';
const TABS = [
  { url: 'https://react.dev/reference/react/useState', title: 'useState – React', active: true },
  { url: 'https://en.wikipedia.org/wiki/B-tree', title: 'B-tree - Wikipedia' },
];

// The browser frame shared by the shots with copy on the left.
async function dockedPanel({ x = 500, y = 20, w = 860, h = 768, scale = 1.2, pageShift = 320, color } = {}) {
  const { panelHost, panelHeight } = browserWindow(canvas, {
    x, y, w, h, scale, tabs: TABS, url: 'react.dev/reference/react/useState', pageImage: PAGE, pageShift,
  });
  const panel = await mountPanel(panelHost, { height: panelHeight, color });
  await refreshPanels([panel]);
  // Chrome draws its side panel header in the theme's color, so it follows the panel's.
  panelHost.parentElement.style.background = panel.win.getComputedStyle(panel.doc.body).backgroundColor;
  return { panel };
}

// Three panels in Chrome colors, staggered, the front one with the color picker open.
async function colorCascade({ x, y, dx, dy, scale, h }) {
  const looks = [['aqua'], ['rose'], ['violet', 'Violet']];
  const panels = [];
  for (const [i, [color]] of looks.entries()) {
    const host = card(x + i * dx, y + i * dy, 360 * scale, h);
    panels.push(await mountPanel(host, { height: h / scale, scale, color }));
  }
  await refreshPanels(panels);
  const front = panels[2];
  front.doc.getElementById('btn-settings').click();
  await wait(400);
  showColorChoice(front, ...looks[2]);
}

function card(x, y, w, h) {
  const el = document.createElement('div');
  el.className = 'card';
  Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
  el.innerHTML = '<div class="panel-host"></div>';
  canvas.appendChild(el);
  return el.querySelector('.panel-host');
}

async function search(panel, query) {
  panel.$('#search-input').val(query).trigger('input');
  await wait(900);
  panel.doc.getElementById('search-input').blur();
  scrollToTop(panel);
}

// The panel keeps the current tab in view, which can leave a half-hidden row at the top.
function scrollToTop(panel) {
  panel.doc.querySelectorAll('*').forEach((el) => { if (el.scrollTop > 0) el.scrollTop = 0; });
}

function rowSpan(panel, titleStart) {
  return [...panel.doc.querySelectorAll('#tree span.fancytree-node')]
    .find((span) => span.textContent.trim().startsWith(titleStart));
}

async function rightClick(panel, el) {
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new panel.win.MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, clientX: r.left + 190, clientY: r.bottom - 4,
  }));
  await wait(400);
}

// Marks a swatch in the open settings menu without saving it, so other panels keep their color.
function showColorChoice(panel, id, name) {
  panel.doc.querySelectorAll('.panel-color-swatch')
    .forEach((s) => s.setAttribute('aria-checked', String(s.dataset.color === id)));
  panel.doc.getElementById('panel-color-name').textContent = name;
}

const shots = {
  async tree() {
    await dockedPanel();
  },

  async search() {
    const { panelHost, page, panelHeight } = browserWindow(canvas, {
      x: 72, y: 216, w: 1136, h: 584, scale: 1.15, tabs: TABS,
      url: 'react.dev/reference/react/useState', pageImage: PAGE,
    });
    const panel = await mountPanel(panelHost, { height: panelHeight });
    await refreshPanels([panel]);
    await search(panel, 'react');

    // The page box, as Alt+S shows it at the top of the page.
    const box = document.createElement('iframe');
    box.src = '/sidepanel/page-search.html';
    const boxW = 472, boxH = 72;
    Object.assign(box.style, {
      position: 'absolute', border: '0', width: `${boxW}px`, height: `${boxH}px`,
      left: `${(page.clientWidth - boxW) / 2}px`, top: '0', colorScheme: 'normal',
    });
    page.appendChild(box);
    await new Promise((resolve) => box.addEventListener('load', resolve, { once: true }));
    // Silenced: its focus and blur messages would clear the panel's highlight.
    box.contentWindow.chrome.runtime.sendMessage = () => Promise.resolve();
    await wait(300);
    const input = box.contentDocument.getElementById('search-input');
    input.value = 'react';
    input.focus();
    input.setSelectionRange(5, 5);
    box.contentDocument.body.classList.add('theme-light');
  },

  async colors() {
    await colorCascade({ x: 560, y: 40, dx: 140, dy: 60, scale: 1.05, h: 640 });
  },

  async saved() {
    const { panel } = await dockedPanel();
    panel.doc.getElementById('btn-saved-groups').click();
    await wait(500);
  },

  async menu() {
    const { panel } = await dockedPanel();
    await rightClick(panel, rowSpan(panel, 'Quick Start'));
  },

  async hero() {
    await dockedPanel({ x: 680, y: 40, w: 1000, h: 820, scale: 1.3, color: 'green' });
  },

  async marquee() {
    await colorCascade({ x: 770, y: 22, dx: 120, dy: 30, scale: 0.95, h: 456 });
  },

  async small() {
    // Small enough to sit wholly inside the tile.
    const scale = 0.5, h = 250;
    const panel = await mountPanel(card(242, 15, 360 * scale, h), { height: h / scale, scale });
    await refreshPanels([panel]);
  },

  async 'readme-groups'() {
    const h = 430;
    const panel = await mountPanel(card(40, 20, 360, h), { height: h });
    await refreshPanels([panel]);
    panel.doc.getElementById('btn-saved-groups').click();
    await wait(500);
  },

  async 'readme-search'() {
    const h = 520;
    const panel = await mountPanel(card(40, 20, 360, h), { height: h });
    await refreshPanels([panel]);
    await search(panel, 'react');
  },
};

await shots[document.body.dataset.shot]();
done();
