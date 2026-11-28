// PDF engine: pdf.js with its own continuous-scroll viewer (text selection, links, forms, find).
import * as pdfjsLib from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import 'pdfjs-dist/web/pdf_viewer.css'
import { hlColor } from './store.js'

globalThis.pdfjsLib = pdfjsLib
pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl
const { EventBus, PDFViewer, PDFLinkService, PDFFindController, SpreadMode } =
  await import('pdfjs-dist/web/pdf_viewer.mjs')

const BASE = new URL('pdfjs/', document.baseURI).href

export class PdfDocView {
  type = 'pdf'
  #listeners = {}
  constructor(host, settings) {
    this.settings = settings
    this.host = host
    host.classList.add('doc-pdf')
    host.innerHTML = `
      <div class="pdf-scroll" tabindex="0"><div class="pdfViewer"></div></div>`
    this.scroller = host.querySelector('.pdf-scroll')
    this.eventBus = new EventBus()
    this.linkService = new PDFLinkService({ eventBus: this.eventBus })
    this.findController = new PDFFindController({ eventBus: this.eventBus, linkService: this.linkService })
    this.viewer = new PDFViewer({
      container: this.scroller,
      eventBus: this.eventBus,
      linkService: this.linkService,
      findController: this.findController,
      textLayerMode: 1,
      annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS,
      removePageBorders: false,
      maxCanvasPixels: 2 ** 25,
      enableAutoLinking: true,
    })
    this.linkService.setViewer(this.viewer)

    this.eventBus.on('pagechanging', () => this.#emitLocation())
    this.eventBus.on('pagesinit', () => {
      this.viewer.currentScaleValue = this.pendingScale ?? 'auto'
      if (this.pendingPage) this.viewer.currentPageNumber = this.pendingPage
      if (this.pendingTop != null) this.scroller.scrollTop = this.pendingTop
      this.#emitLocation()
      this.#emit('ready')
    })
    // user highlights live in a layer inside each page's canvas wrapper (below the text layer)
    this.highlights = []
    const redraw = e => this.#drawHighlights(e.pageNumber)
    this.eventBus.on('pagerender', redraw)
    this.eventBus.on('pagerendered', redraw)
    this.eventBus.on('scalechanging', e => this.#emit('zoom', { scale: e.scale, preset: e.presetValue }))
    this.eventBus.on('updatefindmatchescount', e => this.#emit('find', e.matchesCount))
    this.eventBus.on('updatefindcontrolstate', e => this.#emit('find', { ...e.matchesCount, state: e.state }))

    // keep "fit" zoom modes fitted when the window / sidebar resizes
    this.resizeObs = new ResizeObserver(() => {
      const v = this.viewer.currentScaleValue
      if (this.pdf && ['auto', 'page-width', 'page-fit'].includes(v)) this.viewer.currentScaleValue = v
    })
    this.resizeObs.observe(this.scroller)

    // Ctrl + wheel / pinch zoom anchored at the cursor
    this.scroller.addEventListener('wheel', e => {
      if (!e.ctrlKey) return
      e.preventDefault()
      const factor = Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0025))
      this.zoomBy(factor, [e.clientX, e.clientY])
    }, { passive: false })
  }
  on(name, fn) { (this.#listeners[name] ??= []).push(fn) }
  #emit(name, detail) { for (const fn of this.#listeners[name] ?? []) fn(detail) }

  async open(file, saved) {
    const data = new Uint8Array(await file.arrayBuffer())
    this.task = pdfjsLib.getDocument({
      data,
      cMapUrl: BASE + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: BASE + 'standard_fonts/',
      wasmUrl: BASE + 'wasm/',
      iccUrl: BASE + 'iccs/',
      enableXfa: true,
      isEvalSupported: false,
    })
    this.task.onPassword = (update, reason) => {
      const msg = reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD
        ? 'Incorrect password. Try again:' : 'This document is password protected:'
      this.#emit('password', { msg, update, cancel: () => this.task.destroy() })
    }
    this.pdf = await this.task.promise
    this.pendingPage = saved?.page
    this.pendingScale = saved?.scale
    this.viewer.setDocument(this.pdf)
    this.linkService.setDocument(this.pdf)
    this.viewer.spreadMode = this.settings.pdfSpread ?? SpreadMode.NONE
    const meta = await this.pdf.getMetadata().catch(() => ({}))
    const info = meta?.info ?? {}
    this.metadata = {
      title: (meta?.metadata?.get?.('dc:title') || info.Title || '').trim() || null,
      author: (info.Author || '').trim() || null,
      pages: this.pdf.numPages,
    }
    return this
  }

  get total() { return this.pdf?.numPages ?? 0 }
  get page() { return this.viewer.currentPageNumber }
  #emitLocation() {
    const page = this.viewer.currentPageNumber, total = this.total
    this.#emit('relocate', {
      fraction: total > 1 ? (page - 1) / (total - 1) : 1,
      page, total,
      label: this.viewer.currentPageLabel || String(page),
    })
  }
  savedPosition() {
    return { page: this.page, scale: this.viewer.currentScaleValue }
  }

  // ---- navigation
  next() { this.viewer.nextPage() }
  prev() { this.viewer.previousPage() }
  goToPage(n) { this.viewer.currentPageNumber = Math.max(1, Math.min(this.total, n | 0)) }
  goToFraction(f) { this.goToPage(Math.round(f * (this.total - 1)) + 1) }
  first() { this.goToPage(1) }
  last() { this.goToPage(this.total) }
  scrollBy(dy) { this.scroller.scrollBy({ top: dy * this.scroller.clientHeight, behavior: 'smooth' }) }
  async goToTocItem(item) { if (item.dest) await this.linkService.goToDestination(item.dest) }

  // ---- zoom
  get scale() { return this.viewer.currentScale }
  setZoom(v) { this.viewer.currentScaleValue = String(v) }
  #wheelAcc = 1
  zoomBy(factor, origin) {
    // accumulate tiny wheel/pinch steps (pdf.js rounds scale to 0.01)
    this.#wheelAcc *= factor
    if (Math.abs(Math.log(this.#wheelAcc)) < 0.02) return
    const cur = this.viewer.currentScale
    const target = Math.max(0.1, Math.min(10, cur * this.#wheelAcc))
    this.#wheelAcc = 1
    this.viewer.updateScale({ scaleFactor: target / cur, origin, drawingDelay: 200 })
  }
  zoomIn() { this.zoomBy(1.15) }
  zoomOut() { this.zoomBy(1 / 1.15) }
  rotate(d = 90) { this.viewer.pagesRotation = (this.viewer.pagesRotation + d + 360) % 360 }
  setSpread(mode) { this.viewer.spreadMode = mode }

  // ---- outline
  async getToc() {
    const outline = await this.pdf.getOutline().catch(() => null)
    const map = items => items?.map(i => ({ label: i.title, dest: i.dest, subitems: map(i.items) }))
    return map(outline) ?? []
  }

  // ---- find
  find(query, { again = false, previous = false, caseSensitive = false, wholeWord = false } = {}) {
    this.eventBus.dispatch('find', {
      source: this, type: again ? 'again' : '', query,
      caseSensitive, entireWord: wholeWord, highlightAll: true,
      findPrevious: previous, matchDiacritics: false,
    })
  }
  clearFind() { this.eventBus.dispatch('findbarclose', { source: this }) }

  // ---- thumbnails (rendered lazily by the sidebar)
  async renderThumb(pageNumber, width = 140) {
    const page = await this.pdf.getPage(pageNumber)
    const vp0 = page.getViewport({ scale: 1, rotation: this.viewer.pagesRotation })
    const scale = (width * devicePixelRatio) / vp0.width
    const vp = page.getViewport({ scale, rotation: this.viewer.pagesRotation })
    const canvas = document.createElement('canvas')
    canvas.width = vp.width | 0; canvas.height = vp.height | 0
    await page.render({ canvas, viewport: vp }).promise
    return canvas
  }
  async getCover() {
    try {
      const c = await this.renderThumb(1, 160)
      return c.toDataURL('image/jpeg', 0.7)
    } catch { return null }
  }

  // ---- highlights. Rects are stored in PDF user space so they survive zoom and rotation.
  setHighlights(list) {
    this.highlights = list
    for (let n = 1; n <= this.total; n++) this.#drawHighlights(n)
  }
  #drawHighlights(n) {
    const pv = this.viewer.getPageView?.(n - 1)
    const wrap = pv?.div?.querySelector('.canvasWrapper')
    pv?.div?.querySelector('.hl-layer')?.remove()
    const mine = this.highlights.filter(x => x.page === n)
    if (!wrap || !pv.viewport || !mine.length) return
    const { width: W, height: H } = pv.viewport
    const layer = document.createElement('div')
    layer.className = 'hl-layer'
    for (const hl of mine) for (const r of hl.rects) {
      const [a, b] = pv.viewport.convertToViewportPoint(r[0], r[1])
      const [c, d] = pv.viewport.convertToViewportPoint(r[2], r[3])
      const el = document.createElement('div')
      el.className = 'hl-rect ' + (hl.style === 'underline' ? 'ul' : 'hl')
      el.dataset.id = hl.id
      el.style.cssText = `--c:${hlColor(hl.color)};left:${Math.min(a, c) / W * 100}%;top:${Math.min(b, d) / H * 100}%;` +
        `width:${Math.abs(c - a) / W * 100}%;height:${Math.abs(d - b) / H * 100}%`
      layer.append(el)
    }
    wrap.append(layer)
  }
  /** Turn the current text selection into per-page highlight geometry. */
  selectionToHighlights() {
    const sel = getSelection()
    if (!sel || sel.isCollapsed || !sel.rangeCount) return []
    const range = sel.getRangeAt(0)
    if (!this.scroller.contains(range.commonAncestorContainer)) return []
    const byPage = new Map()
    const root = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentNode
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const nodes = []
    for (let n; (n = walker.nextNode());) if (range.intersectsNode(n)) nodes.push(n)
    for (const node of nodes) {
      const pageEl = node.parentElement?.closest('.textLayer')?.closest('.page')
      if (!pageEl || !node.textContent.trim()) continue
      const r = document.createRange()
      r.selectNodeContents(node)
      if (node === range.startContainer) r.setStart(node, range.startOffset)
      if (node === range.endContainer) r.setEnd(node, range.endOffset)
      const page = +pageEl.dataset.pageNumber
      if (!byPage.has(page)) byPage.set(page, [])
      for (const rect of r.getClientRects()) if (rect.width > 0.5 && rect.height > 0.5) byPage.get(page).push(rect)
    }
    const out = []
    for (const [page, rects] of byPage) {
      const pv = this.viewer.getPageView(page - 1)
      const tl = pv.div.querySelector('.textLayer').getBoundingClientRect()
      const sx = pv.viewport.width / tl.width, sy = pv.viewport.height / tl.height
      const merged = mergeRects(rects).map(({ left, top, right, bottom }) => {
        const [x1, y1] = pv.viewport.convertToPdfPoint((left - tl.left) * sx, (top - tl.top) * sy)
        const [x2, y2] = pv.viewport.convertToPdfPoint((right - tl.left) * sx, (bottom - tl.top) * sy)
        return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)].map(v => Math.round(v * 100) / 100)
      })
      if (merged.length) out.push({ page, rects: merged })
    }
    return out
  }
  /** Bounding box (client coords) of the selection, if it is inside this document. */
  selectionRect() {
    const sel = getSelection()
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null
    const range = sel.getRangeAt(0)
    if (!this.scroller.contains(range.commonAncestorContainer)) return null
    const rects = [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1 && r.height < 200)
    if (!rects.length) return null
    return { top: Math.min(...rects.map(r => r.top)), bottom: Math.max(...rects.map(r => r.bottom)),
      left: Math.min(...rects.map(r => r.left)), right: Math.max(...rects.map(r => r.right)) }
  }
  clearSelection() { getSelection()?.removeAllRanges() }
  /** Which highlight (id) is under a client point, plus its bounding box. */
  hitTest(x, y) {
    for (const el of this.scroller.querySelectorAll('.hl-rect')) {
      const r = el.getBoundingClientRect()
      if (x >= r.left && x <= r.right && y >= r.top - 2 && y <= r.bottom + 2) {
        const all = [...this.scroller.querySelectorAll(`.hl-rect[data-id="${el.dataset.id}"]`)].map(e => e.getBoundingClientRect())
        return { id: el.dataset.id, rect: { top: Math.min(...all.map(r => r.top)), bottom: Math.max(...all.map(r => r.bottom)),
          left: Math.min(...all.map(r => r.left)), right: Math.max(...all.map(r => r.right)) } }
      }
    }
    return null
  }
  /** Scroll so that a highlight is in view. */
  goToHighlight(hl) {
    const r = hl.rects[0]
    this.viewer.scrollPageIntoView({ pageNumber: hl.page, destArray: r ? [null, { name: 'XYZ' }, r[0] - 20, r[3] + 60, null] : null })
  }

  // ---- bookmarks
  bookmarkTarget() {
    return { page: this.page, label: 'Page ' + (this.viewer.currentPageLabel || this.page), fraction: this.total > 1 ? (this.page - 1) / (this.total - 1) : 0 }
  }
  isBookmarked(bm) { return bm.page === this.page }
  goToBookmark(bm) { this.goToPage(bm.page) }

  getSelectionText() { return getSelection()?.toString() ?? '' }
  focus() { this.scroller.focus({ preventScroll: true }) }
  destroy() {
    this.resizeObs.disconnect()
    this.viewer?.cleanup?.()
    this.pdf?.destroy()
    this.task?.destroy()
    this.host.innerHTML = ''
  }
}

// Join the per-glyph-run rects of a selection into one rect per line fragment.
function mergeRects(rects) {
  const rs = [...rects].map(r => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom }))
    .sort((a, b) => (a.top + a.bottom) / 2 - (b.top + b.bottom) / 2 || a.left - b.left)
  const lines = []
  for (const r of rs) {
    const h = r.bottom - r.top, cy = (r.top + r.bottom) / 2
    const line = lines.find(l => Math.abs((l.top + l.bottom) / 2 - cy) < Math.min(h, l.bottom - l.top) * 0.5)
    if (line) line.items.push(r), line.top = Math.min(line.top, r.top), line.bottom = Math.max(line.bottom, r.bottom)
    else lines.push({ top: r.top, bottom: r.bottom, items: [r] })
  }
  const out = []
  for (const l of lines) {
    l.items.sort((a, b) => a.left - b.left)
    const gap = (l.bottom - l.top) * 0.8
    let cur = null
    for (const r of l.items) {
      if (cur && r.left <= cur.right + gap) { cur.right = Math.max(cur.right, r.right); cur.top = Math.min(cur.top, r.top); cur.bottom = Math.max(cur.bottom, r.bottom) }
      else { cur = { ...r }; out.push(cur) }
    }
  }
  return out
}
