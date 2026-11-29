# ChromeTreeBar

**Manage your Chrome tabs in a tree structure with drag-and-drop support, automatic organization in groups, and superior search functionality**

[![Chrome Web Store](https://img.shields.io/badge/Chrome%20Web%20Store-Install-blue?logo=googlechrome)](https://chromewebstore.google.com/detail/chrometreebar/lagpggegakalnfipjmknjmachimpngfg)

![ChromeTreeBar docked in Chrome's side panel, showing tabs nested under the pages that opened them, two colored tab groups, and pinned tabs as tinted pills](docs/images/hero.png)

## 🚀 Install

**[Install from Chrome Web Store →](https://chromewebstore.google.com/detail/chrometreebar/lagpggegakalnfipjmknjmachimpngfg)**

## ✨ Features

### 🌳 Tree Style Hierarchy
Say goodbye to the top tab bar overflowing. ChromeTreeBar displays all your open tabs in a clean, vertical list. You can nest tabs under other tabs by dragging and dropping them, creating a structured hierarchy that mirrors your workflow. When Chrome is set to continue where you left off, your tree comes back after a restart too.

### 🎨 Native Chrome Tab Groups Integration
Do you use Chrome's native Tab Groups? ChromeTreeBar natively supports them! Your colored Tab Groups appear seamlessly in the tree. You can drag tabs in and out of groups, create new groups, or change group colors directly from the sidebar.

### 📌 Pinned Tabs Strip
Your pinned tabs stay at the top where you expect them, as compact pills under the search box instead of the wide tiles Chrome uses. The pills shrink as you pin more, so a full row of pinned tabs costs you a fraction of the vertical space. Each pill is tinted with its site's color; hover one for two seconds to see its title. Pinning stays in sync with Chrome both ways.

Pinned tabs are never lost. Every window has your pins, closing one reopens it straight away, and each pin always comes back to the page you pinned it on, even after a Chrome restart. Unpin a tab to remove it for good. Prefer Chrome's ordinary pinning? Turn off **Keep pinned tabs** in the settings menu.

### 💾 Saved Groups
Close a tab group and ChromeTreeBar keeps it — name, color, tabs, and nesting. Open the Groups dialog to restore any of them with one click, right where you left off.

<img src="docs/images/panel-groups.png" alt="The Tab groups dialog listing saved groups with their color, tab count, and when they were last used" width="380">

### 🪄 Auto-Organize
One click groups your loose tabs by website domain, merging into matching groups when they already exist. Your nested hierarchy survives the grouping.

### 🔖 Integrated Bookmarks
Your Chrome Bookmarks are available right alongside your active tabs. Access your saved pages quickly, search through them, and open them in new or current tabs with a simple right-click.

### 🔎 Instant Search
Looking for that one article you opened 2 hours ago? Use the built-in search bar to instantly filter your open tabs and bookmarks by title or URL. Pinned tabs are filtered too, and matching bookmarks show under just the folders that hold them. The top result is highlighted: `↑`/`↓` move it and `Enter` opens it.

Press `Alt+S` (`Option+S` on Mac) to search from any page. If the panel can't take the keyboard, a search box appears on the page itself and drives the panel's results.

<img src="docs/images/panel-search.png" alt="Searching for &quot;react&quot; shows the matching tabs with the top result highlighted, and the matching bookmarks under their folders" width="380">

### 🖱️ Advanced Context Menu
Right-click any tab or group to unlock powerful actions:
- Duplicate a tab as a nested child of the original
- Pin or unpin a tab
- Mute/unmute tabs playing audio
- Close a tab along with all its nested children simultaneously
- Close every *other* tab, keeping the one you clicked and its children
- Add multiple selected tabs to a new color-coded group
- Open entire folders of bookmarks at once

### ⚡ Multi-Select Support
Hold `Ctrl`/`Cmd` or `Shift` to select multiple tabs at once. You can drag and drop entire branches of tabs, or close them all with a single click.

### 🎨 Themes and Chrome Colors
Choose Light, Dark, or Auto, and pick any of the 15 colors from Chrome's Customize Chrome panel so the side panel matches your browser. Both live in the settings menu behind the gear icon.

### 🔊 Audio Indicators
Tabs playing audio show a speaker icon in the row, so you can find whatever is making noise without hunting. Mute or unmute straight from the right-click menu.

## 🆕 What's New in v1.5.0

- **Search from any page** — press `Alt+S` (`Option+S` on Mac) and a search box appears on the page you're on. Pick a result with `↑`/`↓` and press `Enter`. On pages Chrome keeps extensions out of, the same box opens from the toolbar icon
- **Keyboard search in the panel** — the panel's own search box highlights the top result too; `↑`/`↓` move it and `Enter` opens it
- **Match Chrome's colors** — pick any of the 15 colors from Customize Chrome in the settings menu, in Light, Dark or Auto
- **Your tree survives a restart** — with Chrome set to "Continue where you left off", restored tabs come back nested as they were. The new **On startup** item in settings opens that Chrome setting
- **Pinned tabs in color** — each pill is tinted with its site's color, black or white logos that would vanish against the theme are flipped, and hovering a pill for two seconds shows its title
- **Tidier bookmark results** — search shows only the matching bookmarks and the folders leading to them, with a folder that holds just one folder merged into it ("Work › Projects")
- **Tab groups dialog** restyled to match the settings and right-click menus
- Fixes: rows could be cut off on the left after the panel opened, and dragging a tab showed an old-style drop arrow

## 🔒 Privacy First

Your browsing data belongs to you. ChromeTreeBar operates **entirely locally** within your browser:
- ✅ No accounts required
- ✅ No data is uploaded to external servers
- ✅ No analytics tracking

All your customized tree structures and group settings are saved securely using Chrome's local storage API directly on your device.

## 🎯 Quick Start

1. **Install** the extension from the [Chrome Web Store](https://chromewebstore.google.com/detail/chrometreebar/lagpggegakalnfipjmknjmachimpngfg)
2. **Click** the extension icon in your toolbar (or press `Alt+C`)
3. **Organize** your tabs by dragging and dropping them into a tree structure
4. **Search** through your tabs and bookmarks using the search bar, or press `Alt+S` from any page
5. **Create groups** by selecting multiple tabs and right-clicking

## ⌨️ Keyboard Shortcuts

- `Alt+C` (Windows/Linux) or `Option+C` (Mac) - Toggle side panel
- `Alt+S` (Windows/Linux) or `Option+S` (Mac) - Search tabs and bookmarks from any page
- `↑`/`↓` and `Enter` - Choose a search result and open it
- `Ctrl/Cmd + Click` - Multi-select tabs
- `Shift + Click` - Range select tabs
- `Esc` - Clear search

## 🛠️ Permissions

ChromeTreeBar requires the following permissions:
- **tabs** - Read and manage your open tabs
- **tabGroups** - Access and modify Chrome Tab Groups
- **bookmarks** - Display your bookmarks in the side panel
- **sidePanel** - Render the extension's UI
- **storage** - Save your tree hierarchy locally
- **favicon** - Display website icons
- **activeTab** and **scripting** - Show the search box on the current page when you press `Alt+S` and the panel can't take the keyboard. No page content is read

[Read our Privacy Policy](PRIVACY_POLICY.md)

## 🤝 Contributing

Contributions are welcome! Feel free to:
- Report bugs by opening an issue
- Suggest new features
- Submit pull requests

## 📄 License

MIT License

## 🔗 Links

- [Chrome Web Store](https://chromewebstore.google.com/detail/chrometreebar/lagpggegakalnfipjmknjmachimpngfg)
- [Privacy Policy](PRIVACY_POLICY.md)
- [GitHub Repository](https://github.com/anandsingh1991/ChromeTreeBar)

---

Made with ❤️ for better tab management
