# Lumen Reader

A small, fast, modern document reader for Windows 11, in the spirit of SumatraPDF but with a Fluent-style UI, a Mica backdrop and smooth animations.

**Formats:** PDF · EPUB · MOBI · AZW3 / KF8 / AZW / PRC · FB2 / FBZ · CBZ

## Features

- **Tabs.** Open many documents at once. Opening a second file from Explorer adds a tab to the running window instead of starting a new process.
- **PDF** (pdf.js): continuous scroll, zoom with Ctrl + wheel or pinch, fit width or fit page, two-page view, rotation, outline, page thumbnails, find with highlighting, text selection, links, forms, password-protected files, and JPEG2000/JBIG2 scans. Optional dark pages.
- **E-books** (foliate-js): paginated or scrolling layout, animated page turns, one or two columns, font, size, line spacing, margins, line width and justification, full-book search with results in the sidebar, table of contents, and embedded covers.
- **Touchpad and touch gestures:** pinch with two fingers to zoom PDFs and comics (the zoom follows your fingers and pages re-render once you stop), or to change the text size in e-books. Swipe sideways with two fingers to turn the page; in e-books an up/down swipe or one mouse-wheel notch also turns one page. Pinch-to-zoom also works on touch screens.
- **Bookmarks:** bookmark any page with B or the toolbar button. Bookmarks are listed in the sidebar's **Marks** tab and are saved per document.
- **Highlighter and marker pen** in six colours (yellow, green, blue, pink, orange, purple). Select text and pick a colour from the bar that pops up, or turn on the highlighter (H) to mark every selection straight away. Click a highlight to recolour it, switch between highlighter and marker (underline), copy it or delete it. Highlights survive zoom and rotation and are listed in the **Marks** tab.
- **Dictionary lookup:** select or double-click a word and press D (or the book icon in the selection bar) to see its definitions, pronunciation and examples. It uses the Free Dictionary API, falls back to Wiktionary (which also covers non-English books), and needs an internet connection.
- **Themes:** Auto (follows Windows), Light, Sepia and Dark, plus a choice of accent colour.
- **Reading mode** (F11): full screen and distraction-free. The chrome appears when you move the mouse to the top or bottom edge.
- **Home screen** with recent books, covers and reading progress. The app remembers your position in every file and can reopen the tabs from your last session.
- **File associations** for every supported format. The installer is per-user, so it needs no admin rights.
- **Small size.** The app uses the WebView2 runtime that already ships with Windows 11, so it bundles no browser engine.

## Keyboard shortcuts

| Keys | Action |
|---|---|
| Ctrl+O | Open file |
| Ctrl+W / Ctrl+F4 | Close tab |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab |
| Ctrl+H | Home |
| → / PgDn / Space / n | Next page |
| ← / PgUp / p | Previous page |
| Home / End | First / last page |
| Ctrl+G | Go to page (PDF) or to a percentage (books) |
| Ctrl+F, F3 / Shift+F3 | Find, next / previous match |
| + / − | Zoom (PDF, comics), text size (books) |
| Pinch / Ctrl + wheel | Zoom (PDF, comics), text size (books) |
| Two-finger swipe left / right | Next / previous page |
| Ctrl+0 / Ctrl+1 / Ctrl+2 | Fit page / actual size / fit width (Ctrl+0 also resets comic zoom) |
| Ctrl+6 | Two-page view |
| Ctrl+R | Rotate |
| F9 / Ctrl+B | Sidebar (contents, pages, marks, search) |
| B | Bookmark the current page (again to remove) |
| H | Highlight the selection, or turn the highlighter on / off |
| D | Look up the selected word in the dictionary |
| Del | Delete the highlight you clicked |
| F11 / F5 | Reading mode |
| Ctrl+D | Toggle dark mode |
| Ctrl+, | Settings |
| ? | Show all shortcuts |

## Build

Prerequisites on Windows: [Node.js 20+](https://nodejs.org), [Rust](https://rustup.rs) (MSVC toolchain), and the Visual Studio Build Tools ("Desktop development with C++").

```bash
npm install
```

```bash
npm run app:dev
```

```bash
npm run app:build
```

The installers are written to `src-tauri/target/release/bundle/` (`nsis/*.exe` and `msi/*.msi`).

You can also run the UI in a normal browser for quick iteration with `npm run dev`. Opening files by path needs the desktop app, but the open dialog and drag and drop both work in the browser.

### Build in the cloud (no Windows machine needed)

Push the repo to GitHub and either push a tag such as `v1.0.0` or run the **Build Windows app** workflow by hand. The workflow (`.github/workflows/build-windows.yml`) builds the `.exe` and `.msi` installers on `windows-latest` and attaches them to the release.

### Cross-compile from Linux (optional)

```bash
sudo apt install nsis gcc-mingw-w64-x86-64 g++-mingw-w64-x86-64
```

```bash
rustup target add x86_64-pc-windows-gnu
```

```bash
npx tauri build --target x86_64-pc-windows-gnu --bundles nsis
```

## Project layout

```
index.html, src/          UI (plain JS + CSS, bundled by Vite)
  main.js                 tabs, toolbar, sidebar, search, settings, shortcuts
  pdf-viewer.js           PDF engine wrapper (pdf.js)
  book-viewer.js          EPUB/MOBI/AZW3/FB2/CBZ wrapper (foliate-js)
  vendor/foliate/         vendored foliate-js (MIT)
src-tauri/                native shell (Rust, Tauri 2): file IO, single instance,
                          file associations, Mica, tiny release profile
```

## Licenses

- foliate-js: MIT © John Factotum (`src/vendor/foliate/LICENSE`)
- pdf.js: Apache-2.0 © Mozilla
- Tauri: MIT / Apache-2.0
