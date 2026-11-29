# Store listing artwork

The Chrome Web Store screenshots, promo tiles, and the README images are rendered from the real side panel, not mock-ups. Each page in `compose/` is an extension page that embeds `sidepanel.html` in an iframe, points it at a prepared "scene" window, and lays it out with headline copy. `build.sh` then sizes the 2x captures for the Store and the README.

`compose/` and `build.sh` are tracked. `raw/` (captures) and `out/` (renders) are gitignored, since both are re-shootable and the renders only go to the dashboard or `docs/images/`.

## Rebuilding

Use a throwaway Chrome profile with the unpacked extension loaded from the repo root (the compose pages are served from it as `chrome-extension://<id>/store-assets/compose/…`). The steps below were run with the chrome-devtools MCP browser.

1. Open `compose/setup.html`. It opens the scene window (pins, two tab groups, nested Wikipedia and React tabs), adds the bookmarks the search shot finds, and writes four saved groups. It changes that profile's bookmarks and settings and turns "Keep pinned tabs" off, so the scene's pins stay in their window; the compose pages show the switch as on.
2. Capture the scene's active tab (react.dev useState) at a 1100x900 viewport, 2x, as `raw/page-usestate.png`. It is the page shown in the browser frames.
3. For each compose page, set the viewport, wait for the page title to become `ready`, and save a 2x screenshot as `raw/cap-<page name>.png`:

| Page | Viewport (CSS px, 2x) |
|---|---|
| `shot-1-tree` … `shot-5-menu` | 1280x800 |
| `github-hero` | 1600x900 |
| `promo-marquee` | 1400x560 |
| `promo-small`, `readme-groups`, `readme-search` | 800x600 (cropped by `build.sh`; Chrome won't lay out a window as narrow as 440px) |

4. Run `./build.sh` (needs ImageMagick 7, `brew install imagemagick`).

Copy lives in each compose page's HTML; per-image setup (which dialog or menu is open, search query, panel colors) is in `compose/shots.js`.

## Output

| File | Size | Where it goes |
|---|---|---|
| `screenshot-1-tree.png` … `-5-menu.png` | 1280x800 | Store listing screenshots (max 5) |
| `promo-small-440x280.png` | 440x280 | Store small promo tile |
| `promo-marquee-1400x560.png` | 1400x560 | Store marquee promo tile |
| `github-hero.png` | 1600x900 | Copied to `docs/images/hero.png` |
| `panel-groups.png`, `panel-search.png` | 880 wide (2x) | Copied to `docs/images/` |

The Store rejects images with alpha, so `build.sh` flattens every render onto white.
