// Reflowable / fixed-layout e-books (EPUB, MOBI, AZW3, FB2, CBZ) via foliate-js.
import './vendor/foliate/view.js'
import { Overlayer } from './vendor/foliate/overlayer.js'
import * as CFI from './vendor/foliate/epubcfi.js'
import { hlColor } from './store.js'

const FONTS = {
  original: null,
  serif: `'Iowan Old Style', 'Palatino Linotype', 'Book Antiqua', Georgia, Cambria, serif`,
  sans: `'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif`,
  mono: `'Cascadia Code', Consolas, monospace`,
}

const str = x => !x ? '' : typeof x === 'string' ? x : x[Object.keys(x)[0]] ?? ''
const contributor = c => Array.isArray(c) ? c.map(contributor).join(', ')
  : typeof c === 'string' ? c : str(c?.name)

export class BookDocView {
  type = 'book'
  #listeners = {}
  constructor(host, settings, theme) {
    this.settings = settings
    this.theme = theme
    this.host = host
    host.classList.add('doc-book')
    this.view = document.createElement('foliate-view')
    host.append(this.view)
    this.view.addEventListener('relocate', e => {
      this.location = e.detail
      const { fraction, location, tocItem, pageItem } = e.detail
      this.#emit('relocate', {
        fraction, tocItem,
        page: (location?.current ?? 0) + 1,
        total: location?.total ?? 0,
        label: pageItem ? `Page ${pageItem.label}` : `Loc ${(location?.current ?? 0) + 1} of ${location?.total ?? 0}`,
        chapter: tocItem?.label?.trim(),
      })
    })
    this.view.addEventListener('load', ({ detail: { doc } }) => {
      // forward keys & wheel from inside the book iframe to the app
      doc.addEventListener('keydown', e => {
        const ev = new KeyboardEvent('keydown', {
          key: e.key, code: e.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey,
          altKey: e.altKey, metaKey: e.metaKey, repeat: e.repeat, bubbles: true, cancelable: true,
        })
        host.dispatchEvent(ev)
        if (ev.defaultPrevented) e.preventDefault()
      })
      doc.addEventListener('wheel', e => this.#onWheel(e), { passive: false })
      doc.addEventListener('click', () => this.#emit('click'))
      doc.addEventListener('pointerdown', () => this.#emit('pointerdown'))
      doc.addEventListener('pointerup', e => setTimeout(() => this.#emit('selectend', e), 0))
      doc.addEventListener('dblclick', e => setTimeout(() => this.#emit('selectend', e), 0))
      doc.addEventListener('selectionchange', () => this.#emit('selection'))
    })
    this.view.addEventListener('draw-annotation', e => {
      const { draw, annotation: a } = e.detail
      if (a.style === 'underline') draw(Overlayer.underline, { color: hlColor(a.color), width: 3 })
      else draw(Overlayer.highlight, { color: hlColor(a.color) })
    })
    // a section was (re)rendered: put its highlights back
    this.view.addEventListener('create-overlay', e => {
      for (const hl of this.#hls.values()) if (this.#indexOf(hl) === e.detail.index) this.view.addAnnotation(this.#ann(hl))
    })
    this.view.addEventListener('show-annotation', e => {
      const hl = this.#hls.get(e.detail.value)
      if (hl) this.#emit('annotation-click', { id: hl.id, rect: rangeRect(e.detail.range, this.host) })
    })
    this.view.addEventListener('external-link', e => {
      e.preventDefault()
      this.#emit('external-link', e.detail.a?.href || e.detail.href_)
    })
    // wheel events over the margins (outside the book iframe)
    host.addEventListener('wheel', e => this.#onWheel(e), { passive: false })
  }

  // Mouse wheel and touchpad: one page per wheel notch or per swipe. A touchpad swipe keeps
  // sending (inertia) events after the turn; those are ignored until the gesture has ended.
  #wh = { acc: 0, locked: false, last: 0 }
  #onWheel(e) {
    if (e.ctrlKey) {
      e.preventDefault()
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 600 : 1
      this.#emit('ctrlwheel', { deltaY: e.deltaY * unit, x: e.clientX, y: e.clientY })
      return
    }
    if (e.defaultPrevented) return
    const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 600 : 1
    const dx = e.deltaX * unit, dy = e.deltaY * unit
    const horiz = Math.abs(dx) > Math.abs(dy) * 1.2
    const paged = this.isFixed || this.settings.flow === 'paginated'
    if (!horiz && !paged) return                       // scrolled layout: native scrolling
    if (this.isFixed && this.#fxlZoomed) return        // zoomed comic page: let it pan
    e.preventDefault()
    const w = this.#wh, now = performance.now()
    const gap = now - w.last
    w.last = now
    const d = horiz ? dx : dy
    // a separate mouse-wheel notch starts a new gesture; so does a pause in touchpad events
    const notch = gap > 60 && Math.abs(d) >= 50 && Number.isInteger(d)
    if (gap > 200 || notch) { w.acc = 0; w.locked = false }
    if (w.locked || !d) return
    w.acc += d
    if (!notch && Math.abs(w.acc) < 60) return
    w.locked = true
    if (horiz) w.acc > 0 ? this.next() : this.prev()
    else w.acc > 0 ? this.forwardPage() : this.backPage()
  }
  handleWheel(e) { this.#onWheel(e) }

  // The paginator ignores turns while one is animating. Keep the latest request and run it
  // when the current turn ends, so fast wheel notches and held arrow keys are not lost.
  // At most two turns wait, so holding a key down cannot run far ahead.
  #turning = null
  #queue = []
  #turn(fn) {
    if (this.#turning) {
      if (this.#queue.length < 2) this.#queue.push(fn)
      return this.#turning
    }
    this.#turning = Promise.resolve().then(fn).catch(e => console.warn(e)).finally(() => {
      this.#turning = null
      const q = this.#queue.shift()
      if (q && !this.destroyed) this.#turn(q)
    })
    return this.#turning
  }

  // ---- zoom for fixed-layout books and comics (reflowable books change text size instead)
  #fxlZoomed = false
  #fxlFit = 1
  #fxlAcc = 1
  #fxlRaf = 0
  #fxlScale() {
    for (const { doc } of this.view.renderer?.getContents?.() ?? []) {
      const fr = doc?.defaultView?.frameElement
      if (fr?.offsetWidth > 0) return fr.getBoundingClientRect().width / fr.offsetWidth
    }
    return null
  }
  zoomBy(factor) {
    if (!this.isFixed || !(factor > 0)) return
    this.#fxlAcc *= factor
    this.#fxlRaf ||= requestAnimationFrame(() => {
      this.#fxlRaf = 0
      const cur = this.#fxlScale()
      if (!cur) return
      if (!this.#fxlZoomed) this.#fxlFit = cur
      const target = Math.min(this.#fxlFit * 6, cur * this.#fxlAcc)
      this.#fxlAcc = 1
      if (target <= this.#fxlFit * 1.01) return this.resetZoom()
      this.#fxlZoomed = true
      this.view.renderer.setAttribute('zoom', target.toFixed(4))
    })
  }
  resetZoom() {
    if (!this.isFixed) return
    this.#fxlZoomed = false
    this.view.renderer?.setAttribute('zoom', 'fit-page')
  }
  on(name, fn) { (this.#listeners[name] ??= []).push(fn) }
  #emit(name, detail) { for (const fn of this.#listeners[name] ?? []) fn(detail) }

  async open(file, saved) {
    await this.view.open(file)
    const { book } = this.view
    book.transformTarget?.addEventListener('data', ({ detail }) => {
      detail.data = Promise.resolve(detail.data).catch(() => '')
    })
    this.book = book
    this.metadata = {
      title: str(book.metadata?.title).trim() || null,
      author: contributor(book.metadata?.author).trim() || null,
      language: str(book.metadata?.language),
      fixed: this.view.isFixedLayout,
    }
    this.applySettings()
    await this.view.init({ lastLocation: saved?.cfi, showTextStart: !saved })
    this.#emit('ready')
    return this
  }

  get isFixed() { return this.view.isFixedLayout }

  css() {
    const s = this.settings, t = this.theme()
    const font = FONTS[s.fontFamily]
    // Publishers often hard-code black text and white backgrounds. In the dark and sepia
    // themes those are overridden, otherwise the text is unreadable on the page colour.
    const force = t.name !== 'light'
    return `
      @namespace epub "http://www.idpf.org/2007/ops";
      html { color-scheme: ${t.dark ? 'dark' : 'light'}; color: ${t.fg} !important; background: ${t.bg} !important; touch-action: pan-x pan-y; }
      html, body { font-size: ${s.fontSize}px !important; }
      body { background: transparent !important; color: ${t.fg} ${force ? '!important' : ''}; }
      body * { color: inherit ${force ? '!important' : ''}; }
      ${force ? `
      body *:not(img):not(svg):not(svg *):not(video):not(canvas):not(mark) {
        background-color: transparent !important; background-image: none !important;
        border-color: ${t.dark ? 'rgba(255,255,255,.18)' : 'rgba(74,59,42,.25)'} !important;
        text-shadow: none !important; -webkit-text-fill-color: currentColor !important;
      }
      a:link *, a:visited * { color: inherit !important; }
      svg text { fill: currentColor; }` : ''}
      ${font ? `body, p, li, blockquote, dd, div, span, a { font-family: ${font} !important; }` : ''}
      p, li, blockquote, dd {
        line-height: ${s.lineHeight} !important;
        text-align: ${s.justify ? 'justify' : 'start'};
        hyphens: auto; -webkit-hyphens: auto;
        widows: 2; orphans: 2;
      }
      [align="left"] { text-align: left; } [align="right"] { text-align: right; }
      [align="center"] { text-align: center; }
      a:link, a:visited { color: ${t.link} ${force ? '!important' : ''}; }
      pre { white-space: pre-wrap !important; }
      img, svg { max-width: 100%; }
      /* line art and formulas are often black on transparent: give them a light card */
      ${t.dark ? 'img:not([src*=".svg"]) { filter: brightness(.88); } img, svg:not(:root) { background-color: #ececec; border-radius: 2px; }' : ''}
      ::selection { background: ${t.selection}; }
      aside[epub|type~="endnote"], aside[epub|type~="footnote"],
      aside[epub|type~="note"], aside[epub|type~="rearnote"] { display: none; }
    `
  }
  applySettings() {
    const r = this.view.renderer, s = this.settings
    if (!r) return
    if (!this.isFixed) {
      r.setAttribute('flow', s.flow)
      r.setAttribute('margin', s.margin + 'px')
      r.setAttribute('gap', '6%')
      r.setAttribute('max-inline-size', s.maxWidth + 'px')
      r.setAttribute('max-column-count', s.columns)
    }
    s.animated ? r.setAttribute('animated', '') : r.removeAttribute('animated')
    r.setStyles?.(this.css())
  }

  // ---- highlights (foliate annotations keyed by CFI)
  #hls = new Map()
  #ann = hl => ({ value: hl.cfi, color: hl.color, style: hl.style })
  #indexOf(hl) {
    try { return hl._index ??= this.view.resolveNavigation(hl.cfi)?.index } catch { return -1 }
  }
  setHighlights(list) {
    const next = new Map(list.map(hl => [hl.cfi, hl]))
    for (const cfi of this.#hls.keys()) if (!next.has(cfi)) this.view.deleteAnnotation({ value: cfi })
    for (const [cfi, hl] of next) {
      const old = this.#hls.get(cfi)
      if (!old || old.color !== hl.color || old.style !== hl.style) this.view.addAnnotation(this.#ann(hl)).catch?.(() => {})
    }
    this.#hls = new Map([...next].map(([k, v]) => [k, { ...v }]))
  }
  #selection() {
    for (const { doc, index } of this.view.renderer?.getContents?.() ?? []) {
      const sel = doc.getSelection()
      if (sel && !sel.isCollapsed && sel.rangeCount) return { sel, range: sel.getRangeAt(0), index, doc }
    }
    return null
  }
  /** The selected text as highlight data (cfi, text) */
  selectionToHighlight() {
    const s = this.#selection()
    if (!s) return null
    const text = s.sel.toString().trim()
    if (!text) return null
    return { cfi: this.view.getCFI(s.index, s.range), text }
  }
  selectionRect() { const s = this.#selection(); return s ? rangeRect(s.range, this.host) : null }
  clearSelection() { for (const { doc } of this.view.renderer?.getContents?.() ?? []) doc.getSelection()?.removeAllRanges() }
  goToHighlight(hl) { return this.view.goTo(hl.cfi) }
  compare(a, b) { try { return CFI.compare(a.cfi, b.cfi) } catch { return 0 } }

  // ---- bookmarks
  bookmarkTarget() {
    const loc = this.location
    if (!loc?.cfi) return null
    return { cfi: CFI.collapse(loc.cfi), label: loc.tocItem?.label?.trim() || 'Bookmark', fraction: loc.fraction ?? 0 }
  }
  isBookmarked(bm) {
    const cfi = this.location?.cfi
    if (!cfi || !bm.cfi) return false
    try { return CFI.compare(bm.cfi, CFI.collapse(cfi)) >= 0 && CFI.compare(bm.cfi, CFI.collapse(cfi, true)) <= 0 } catch { return false }
  }
  goToBookmark(bm) { return this.view.goTo(bm.cfi) }

  savedPosition() { return this.location?.cfi ? { cfi: this.location.cfi } : null }

  // next/prev are spatial (right/left, so right-to-left books follow the arrow keys);
  // forwardPage/backPage follow reading order (wheel down, Space, PageDown)
  next() { return this.#turn(() => this.view.goRight()) }
  prev() { return this.#turn(() => this.view.goLeft()) }
  forwardPage() { return this.#turn(() => this.view.next()) }
  backPage() { return this.#turn(() => this.view.prev()) }
  nextSection() { return this.view.renderer.nextSection?.() }
  prevSection() { return this.view.renderer.prevSection?.() }
  first() { return this.view.goTo(0) }
  last() { return this.view.goToFraction(0.9999) }
  goToFraction(f) { return this.view.goToFraction(f) }
  goToTocItem(item) { return this.view.goTo(item.href) }
  goTo(target) { return this.view.goTo(target) }
  scrollBy(d) { d > 0 ? this.forwardPage() : this.backPage() }
  back() { this.view.history.back() }
  forward() { this.view.history.forward() }
  getSectionFractions() { return this.view.getSectionFractions() }

  async getToc() {
    const map = items => items?.map(i => ({ label: str(i.label).trim(), href: i.href, subitems: map(i.subitems) }))
    return map(this.book.toc) ?? []
  }
  get tocHref() { return this.location?.tocItem?.href }

  async *search(query, opts = {}) {
    const color = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#6c5ce7'
    for await (const r of this.view.search({
      query, matchCase: !!opts.caseSensitive, matchWholeWords: !!opts.wholeWord,
      draw: Overlayer.highlight, drawOptions: { color },
    })) {
      if (r === 'done') return
      if (r.subitems) yield { label: r.label, items: r.subitems }
      else if (r.cfi) yield { label: '', items: [r] }
      else if (r.progress != null) yield { progress: r.progress }
    }
  }
  clearFind() { this.view.clearSearch(); this.view.deselect() }
  select(cfi) { return this.view.select(cfi) }

  async getCover() {
    try {
      const blob = await this.book.getCover?.()
      if (!blob) return null
      const bmp = await createImageBitmap(blob)
      const w = 160, h = Math.round(bmp.height * w / bmp.width)
      const c = Object.assign(document.createElement('canvas'), { width: w * 2, height: h * 2 })
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height)
      return c.toDataURL('image/jpeg', 0.72)
    } catch { return null }
  }

  getSelectionText() {
    for (const { doc } of this.view.renderer?.getContents?.() ?? []) {
      const t = doc.getSelection()?.toString()
      if (t) return t
    }
    return ''
  }
  focus() {
    const doc = this.view.renderer?.getContents?.()[0]?.doc
    if (doc) doc.defaultView.focus()
    else this.host.focus?.()
  }
  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    cancelAnimationFrame(this.#fxlRaf)
    this.view.close?.()
    this.view.remove()
    this.host.innerHTML = ''
  }
}

// Client-space bounding box of a range inside a book iframe
function rangeRect(range, hostEl) {
  const frame = range.startContainer.ownerDocument?.defaultView?.frameElement
  const off = frame?.getBoundingClientRect() ?? { left: 0, top: 0 }
  const host = hostEl?.getBoundingClientRect()
  let rects = [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1)
    .map(r => ({ left: r.left + off.left, right: r.right + off.left, top: r.top + off.top, bottom: r.bottom + off.top }))
  // paginated books are laid out in columns; keep the part that is on screen
  if (host) rects = rects.filter(r => r.right > host.left && r.left < host.right)
  if (!rects.length) return null
  return { top: Math.min(...rects.map(r => r.top)), bottom: Math.max(...rects.map(r => r.bottom)),
    left: Math.min(...rects.map(r => r.left)), right: Math.max(...rects.map(r => r.right)) }
}
