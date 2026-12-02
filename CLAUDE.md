# Lumen Reader — working notes

Small, modern Windows 11 document reader (PDF, EPUB, MOBI/AZW3, FB2, CBZ), similar in spirit to SumatraPDF.
Repo: https://github.com/Recon1772/lumen-reader · Released: v1.0.0 (NSIS .exe 3.5 MB, .msi 4.1 MB), v1.0.1 (bookmarks, highlighter / marker, dictionary), v1.0.2 (touchpad / touch gestures, smoother animation, fixes), v1.0.3 (EPUB dark-mode fix, blue light filter, touchpad pinch fix, PDF notes, comments on highlights, page export).

## Stack
- Tauri 2 shell (`src-tauri/`, Rust): file reading (`read_file` returns raw bytes), file writing (`write_file`: raw request body, percent-encoded path in the `path` header), single-instance (a second launch opens a new tab), launch-arg files, Mica backdrop, dialog and opener plugins. The release profile is size-optimised.
- UI: plain JS + CSS via Vite (`src/`). No framework.
  - `main.js`: tabs, toolbar, sidebar (contents / pages / marks / search), find bar, settings popover, home screen, shortcuts, drag and drop, session restore.
  - `pdf-viewer.js`: wraps pdf.js `PDFViewer` (continuous scroll, find controller, thumbnails, zoom that accumulates small wheel steps).
  - `book-viewer.js`: wraps vendored foliate-js `<foliate-view>`. Keys and wheel events inside the book iframe are forwarded to the host.
  - `platform.js`: Tauri/browser abstraction. The UI also runs in a plain browser.
  - `store.js`: settings, recents (with cover data URLs), per-file positions, session, per-file marks (`lumen.marks.<key>`: bookmarks + highlights), highlight colours, all in localStorage.
  - Marks (v1.0.1): `main.js` owns the selection bar (`#selbar`), Marks pane, highlighter popover and dictionary card. Viewers expose the same API: `setHighlights`, `selectionToHighlight(s)`, `selectionRect`, `clearSelection`, `goToHighlight`, `bookmarkTarget`, `isBookmarked`, `goToBookmark`.
  - PDF highlights are stored as rects in PDF user space and drawn into a `.hl-layer` inside each page's `.canvasWrapper` on `pagerender`/`pagerendered` (pdf.js removes unknown page children on reset). Book highlights are foliate annotations keyed by CFI and re-added on `create-overlay`.
  - Notes (v1.0.3): `marks.notes` are PDF sticky notes `{page, x, y}` in PDF user space, drawn as `.note-pin` buttons in a `.note-layer` appended to the page div (z-index above text/annotation layers, redrawn on pagerender/annotationlayerrendered). Highlights may have a `note` (comment). `#note-pop` edits both; an empty new sticky note is dropped on close.
  - Export (v1.0.3, `export.js`, lazy-loaded with pdf-lib): pages are copied with pdf-lib (`viewer.getData()`), highlights/notes added as Highlight/Underline/Text annotations with appearance streams. Files pdf-lib can't load (encrypted) are rasterised. Images come from `PdfDocView.renderPage` with marks painted on. `platform.saveFile`/`pickFolder`/`writeFile`; in a browser they download.
  - Blue light filter: fixed `#night-filter` overlay, warm colour with `mix-blend-mode: multiply`, opacity = strength.
  - Dictionary: api.dictionaryapi.dev (English), fallback en.wiktionary.org REST `page/definition` (all languages). Online only.
- `src/vendor/foliate/`: subset of foliate-js (MIT), with the PDF branch removed from `view.js` because PDFs go to pdf.js. Local patches: `fixed-layout.js` host uses `safe center`; `paginator.js` turn animation is 240 ms (was 300). The upstream commit is in `VERSION`.
- `vite.config.js` copies pdf.js cmaps, standard_fonts, iccs and wasm (openjpeg, jbig2, qcms) into `public/pdfjs/` (gitignored).

## Gotchas learned
- `pdfjs-dist/web/pdf_viewer.css` defines `.sidebar`, so our panel is `.side-panel`. Check for class collisions with that CSS.
- `pdf_viewer.mjs` needs `globalThis.pdfjsLib` set before it is imported, which is why it is imported dynamically.
- The `mica` class is added only on Windows 11 (`userAgentData` platformVersion >= 13). The window is transparent, so without that class the backgrounds must stay opaque.
- pdf.js 6 `PageViewport` has no `convertToViewportRectangle`; convert two points with `convertToViewportPoint`.
- In Chromium, `Selection.addRange` is ignored while a range exists; call `removeAllRanges()` first (matters in tests).
- Gestures: WebView2 delivers touchpad pinch as `wheel` with `ctrlKey` and small fractional `deltaY`; `Math.exp(-deltaY * 0.01)` matches the finger scale. Mouse-wheel notches are |deltaY| >= 50. Wheel handlers turn one page per swipe/notch and ignore inertia until a 200 ms gap.
- PDF zoom is batched to one `updateScale` per animation frame with `drawingDelay`, so pages re-render only after a pinch ends. The fit-zoom ResizeObserver is debounced (120 ms).
- foliate's paginator ignores turns while its turn animation runs; `BookDocView` queues up to two turns. `next`/`prev` are spatial (right/left), `forwardPage`/`backPage` follow reading order (RTL books).
- Fixed-layout zoom sets the `zoom` attribute on `foliate-fxl`; its host CSS was patched to `safe center` so zoomed pages can be panned to every edge.
- Don't animate layout properties (sidebar width, grid rows): the PDF re-fits and foliate re-paginates on every frame. The sidebar changes width once and only its contents slide in.
- Touchpad pinch: wry ties WebView2 `IsPinchZoomEnabled` to `zoomHotkeysEnabled`. Users reported pinch doing nothing with it off (Tauri's default); most likely WebView2 then swallows the gesture, so `zoomHotkeysEnabled` is true and the app blocks window zoom itself: a capture-phase `wheel` listener on window prevents every Ctrl+wheel, and Ctrl +/-/0 are prevented in inputs too.
- EPUB dark/sepia: publishers' CSS hard-codes colours; `BookDocView.css()` forces colours with `!important` and clears element backgrounds in non-light themes (also stops foliate's paginator copying a white body background). Images get a light card in dark mode so black-on-transparent line art stays visible.
- Popover and find-bar inputs keep focus after they close. Blur them and refocus the viewer, otherwise shortcuts stop working.

## Build / release
- **Release policy (owner's standing instruction):** every update is released. Bump the version in `package.json`, `package-lock.json` (2 places), `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock`, push to `main`, then dispatch the workflow with `release_tag` = `v<version>`: `gh api -X POST repos/Recon1772/lumen-reader/actions/workflows/build-windows.yml/dispatches -f ref=main -f 'inputs[release_tag]=v<version>'`. Wait for the run and confirm the release has the .exe and .msi.
- Dev in browser: `npm run dev` (port 1420). Desktop: `npm run app:dev` / `npm run app:build` on Windows.
- CI: `.github/workflows/build-windows.yml` builds .exe and .msi on windows-latest. It runs on a `v*` tag push, or by manual dispatch with an optional `release_tag` input that creates the tag and the GitHub Release.
- Cloud sessions: the agent proxy blocks git tag pushes and the REST tag/ref API, so release via manual dispatch with `release_tag`. `gh` GraphQL commands (such as `gh release view`) are blocked; use `gh api repos/...`. CI artifacts can't be downloaded (blob host blocked).
- Linux cross-build works: `npx tauri build --target x86_64-pc-windows-gnu --bundles nsis` (needs nsis and mingw-w64).

## Status / next ideas
- Not yet run on real Windows. Still to check: Mica, window controls, Explorer double-click and file associations, drag and drop of file paths.
- Only tested with generated samples (a Chromium-printed PDF, a hand-made EPUB3, an uncompressed MOBI6). Real Kindle files (compressed, KF8) are untested.
- Installer is unsigned (SmartScreen warning).
- Pinch fix (zoomHotkeysEnabled) is based on reading wry's source; confirm on a real precision touchpad.
- Possible features: offline dictionary, text-to-speech (foliate `tts.js` is vendored but unused), print, comic-book two-page mode, translations.
