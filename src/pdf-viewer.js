// PDF engine: pdf.js with its own continuous-scroll viewer (text selection, links, forms, find).
import * as pdfjsLib from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import 'pdfjs-dist/web/pdf_viewer.css'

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
