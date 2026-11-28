// Reflowable / fixed-layout e-books (EPUB, MOBI, AZW3, FB2, CBZ) via foliate-js.
import './vendor/foliate/view.js'
import { Overlayer } from './vendor/foliate/overlayer.js'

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
      doc.addEventListener('wheel', e => {
        if (e.ctrlKey) { e.preventDefault(); this.#emit('ctrlwheel', e.deltaY) }
        else if (this.settings.flow === 'paginated' && Math.abs(e.deltaY) > 20) {
          clearTimeout(this.wheelT)
          if (!this.wheelLock) {
            this.wheelLock = true
            e.deltaY > 0 ? this.next() : this.prev()
          }
          this.wheelT = setTimeout(() => this.wheelLock = false, 250)
        }
      }, { passive: false })
      doc.addEventListener('click', () => this.#emit('click'))
      doc.addEventListener('selectionchange', () => this.#emit('selection'))
    })
    this.view.addEventListener('draw-annotation', e => {
      e.detail.draw(Overlayer.highlight, { color: 'var(--accent)' })
    })
    this.view.addEventListener('external-link', e => {
      e.preventDefault()
      this.#emit('external-link', e.detail.a?.href || e.detail.href_)
    })
    host.addEventListener('wheel', e => {
      if (e.ctrlKey) { e.preventDefault(); this.#emit('ctrlwheel', e.deltaY) }
    }, { passive: false })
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
    return `
      @namespace epub "http://www.idpf.org/2007/ops";
      html { color-scheme: ${t.dark ? 'dark' : 'light'}; color: ${t.fg}; background: ${t.bg} !important; }
      html, body { font-size: ${s.fontSize}px !important; }
      body * { color: inherit; }
      ${font ? `body, p, li, blockquote, dd, div, span, a { font-family: ${font} !important; }` : ''}
      p, li, blockquote, dd {
        line-height: ${s.lineHeight} !important;
        text-align: ${s.justify ? 'justify' : 'start'};
        hyphens: auto; -webkit-hyphens: auto;
        widows: 2; orphans: 2;
      }
      [align="left"] { text-align: left; } [align="right"] { text-align: right; }
      [align="center"] { text-align: center; }
      a:link, a:visited { color: ${t.link}; }
      pre { white-space: pre-wrap !important; }
      img, svg { max-width: 100%; }
      ${t.dark ? 'img:not([src*=".svg"]) { filter: brightness(.9); }' : ''}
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

  savedPosition() { return this.location?.cfi ? { cfi: this.location.cfi } : null }

  next() { return this.view.goRight() }
  prev() { return this.view.goLeft() }
  nextSection() { return this.view.renderer.nextSection?.() }
  prevSection() { return this.view.renderer.prevSection?.() }
  first() { return this.view.goTo(0) }
  last() { return this.view.goToFraction(0.9999) }
  goToFraction(f) { return this.view.goToFraction(f) }
  goToTocItem(item) { return this.view.goTo(item.href) }
  goTo(target) { return this.view.goTo(target) }
  scrollBy(d) { d > 0 ? this.next() : this.prev() }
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
  destroy() { this.view.close?.(); this.view.remove(); this.host.innerHTML = '' }
}
