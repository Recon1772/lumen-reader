import { icons } from './icons.js'
import { settings, saveSettings, recents, positions, session, docKey, marks, uid, HL_COLORS, hlColor } from './store.js'
import {
  isTauri, pickFiles, loadSource, fileExists, takeLaunchFiles, onOpenFiles, onDropPaths,
  windowApi, basename, openExternal, FILE_EXTS,
} from './platform.js'

const $ = s => document.querySelector(s)
const $$ = s => [...document.querySelectorAll(s)]
const h = (tag, props = {}, ...kids) => {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v
    else if (k === 'html') el.innerHTML = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (v != null && v !== false) el.setAttribute(k, v)
  }
  el.append(...kids.flat().filter(x => x != null))
  return el
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms) } }
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)')

// ---------------------------------------------------------------- icons
for (const [id, ic] of Object.entries({
  'btn-home': 'logo', 'btn-newtab': 'plus', 'win-min': 'min', 'win-max': 'max', 'win-close': 'close',
  'btn-sidebar': 'sidebar', 'btn-open': 'open', 'btn-prev': 'left', 'btn-next': 'right',
  'btn-zoom-out': 'zoomOut', 'btn-zoom-in': 'zoomIn', 'btn-fit-width': 'fitWidth', 'btn-fit-page': 'fitPage',
  'btn-rotate': 'rotate', 'btn-spread': 'spread', 'btn-search': 'search', 'btn-full': 'fullscreen',
  'btn-settings': 'settings', 'btn-bookmark': 'bookmark', 'btn-hl-menu': 'down', 'find-prev': 'up', 'find-next': 'down', 'find-close': 'close',
})) $('#' + id).innerHTML = icons[ic]
$('.find-ico').innerHTML = icons.search
$('.drop-ico').innerHTML = icons.open
if (!isTauri) $('#win-controls').remove()
else document.documentElement.classList.add('tauri')
// Mica only exists on Windows 11 (platformVersion >= 13); elsewhere keep opaque backgrounds
if (isTauri) navigator.userAgentData?.getHighEntropyValues(['platformVersion']).then(v => {
  if (navigator.userAgentData.platform === 'Windows' && parseInt(v.platformVersion) >= 13)
    document.documentElement.classList.add('mica')
}).catch(() => {})

// ---------------------------------------------------------------- theme
const THEMES = {
  light: { bg: '#ffffff', fg: '#1f1f23', link: '#3b5bdb', selection: 'rgba(108,92,231,.28)', dark: false },
  sepia: { bg: '#f5ecd9', fg: '#4a3b2a', link: '#8a4b16', selection: 'rgba(180,120,40,.3)', dark: false },
  dark: { bg: '#1b1b1f', fg: '#d9d9de', link: '#9db4ff', selection: 'rgba(140,125,255,.38)', dark: true },
}
const darkMQ = matchMedia('(prefers-color-scheme: dark)')
const effectiveTheme = () => settings.theme === 'system' ? (darkMQ.matches ? 'dark' : 'light') : settings.theme
const themeColors = () => THEMES[effectiveTheme()]
function applyTheme() {
  const t = effectiveTheme()
  const root = document.documentElement
  root.dataset.theme = t
  root.style.setProperty('--accent', settings.accent)
  root.classList.toggle('pdf-night', settings.pdfNight && THEMES[t].dark)
  $('#btn-theme').innerHTML = THEMES[t].dark ? icons.sun : icons.moon
  for (const tab of tabs) if (tab.viewer?.type === 'book') tab.viewer.applySettings()
}
darkMQ.addEventListener('change', applyTheme)

// ---------------------------------------------------------------- tabs
const tabs = []
let active = null
let tabSeq = 0
const stage = $('#stage')

const FORMAT_LABEL = { pdf: 'PDF', epub: 'EPUB', mobi: 'MOBI', azw: 'AZW', azw3: 'AZW3', kf8: 'KF8', prc: 'PRC', fb2: 'FB2', fbz: 'FBZ', cbz: 'CBZ' }
const extOf = name => (name.match(/\.([a-z0-9]+)$/i)?.[1] ?? '').toLowerCase()

async function openSources(srcs) {
  let last
  for (const s of srcs) last = await openOne(s)
  return last
}
const openPaths = paths => openSources(paths.map(path => ({ path })))

async function openOne(src) {
  const name = src.file?.name ?? basename(src.path)
  const ext = extOf(name)
  if (src.path) {
    const existing = tabs.find(t => t.path?.toLowerCase() === src.path.toLowerCase())
    if (existing) return activate(existing)
  }
  const tab = {
    id: ++tabSeq, path: src.path, name, format: FORMAT_LABEL[ext] ?? ext.toUpperCase(),
    title: name.replace(/\.[^.]+$/, ''), loading: true,
  }
  tab.host = h('div', { class: 'doc-host loading' },
    h('div', { class: 'loader' }, h('div', { class: 'spinner' }), h('span', {}, `Opening ${name}…`)))
  stage.insertBefore(tab.host, $('#findbar'))
  tab.el = h('div', { class: 'tab entering', title: src.path ?? name, role: 'tab' },
    h('span', { class: 'tab-badge', 'data-fmt': tab.format }, tab.format.slice(0, 4)),
    h('span', { class: 'tab-title' }, tab.title),
    h('button', { class: 'tab-close', title: 'Close (Ctrl+W)', html: icons.close,
      onclick: e => { e.stopPropagation(); closeTab(tab) } }))
  tab.el.addEventListener('mousedown', e => { if (e.button === 1) { e.preventDefault(); closeTab(tab) } })
  tab.el.addEventListener('click', () => activate(tab))
  $('#tabs').append(tab.el)
  requestAnimationFrame(() => requestAnimationFrame(() => tab.el.classList.remove('entering')))
  tabs.push(tab)
  activate(tab)

  try {
    const file = await loadSource(src)
    tab.key = docKey(file.name, file.size, src.path)
    const head = new Uint8Array(await file.slice(0, 5).arrayBuffer())
    const isPdf = ext === 'pdf' || String.fromCharCode(...head) === '%PDF-'
    const saved = positions.get(tab.key)
    let viewer
    if (isPdf) {
      const { PdfDocView } = await import('./pdf-viewer.js')
      viewer = new PdfDocView(tab.host, settings)
      viewer.on('password', ({ msg, update, cancel }) => askPassword(msg).then(p => {
        if (p != null) return update(p)
        tab.cancelled = true
        cancel()
      }))
    } else {
      const { BookDocView } = await import('./book-viewer.js')
      viewer = new BookDocView(tab.host, settings, themeColors)
    }
    tab.viewer = viewer
    wireViewer(tab)
    await viewer.open(file, saved)
    if (!tabs.includes(tab)) return viewer.destroy()
    tab.marks = marks.get(tab.key)
    viewer.setHighlights(tab.marks.highlights)
    tab.loading = false
    tab.host.classList.remove('loading')
    tab.host.querySelector('.loader')?.remove()
    tab.title = viewer.metadata.title || tab.title
    tab.el.querySelector('.tab-title').textContent = tab.title
    tab.toc = await viewer.getToc()
    if (active === tab) { renderSidebar(); updateChrome() }
    const item = { key: tab.key, path: src.path, name, title: tab.title, author: viewer.metadata.author, format: tab.format }
    recents.upsert(item)
    viewer.getCover().then(cover => cover && recents.update(tab.key, { cover }))
    saveSession()
    return tab
  } catch (e) {
    if (!tab.cancelled && tabs.includes(tab)) {
      console.error(e)
      toast(`Couldn't open “${name}”: ${e?.message ?? e}`, 'error')
    }
    closeTab(tab)
  }
}

function wireViewer(tab) {
  const v = tab.viewer
  const persist = debounce(() => {
    const pos = v.savedPosition()
    if (pos && tab.key) positions.set(tab.key, pos)
    if (tab.key && tab.loc) recents.update(tab.key, { progress: tab.loc.fraction })
  }, 400)
  v.on('relocate', loc => {
    tab.loc = loc
    persist()
    if (tab === active) { updateLocation(); highlightToc(); updateBookmarkBtn(); hideSelbar() }
  })
  v.on('zoom', () => tab === active && updateZoomLabel())
  v.on('find', c => tab === active && v.type === 'pdf' && setFindCount(c))
  v.on('ctrlwheel', ({ deltaY }) => {
    if (v.isFixed) v.zoomBy(Math.abs(deltaY) < 50 ? Math.exp(-deltaY * 0.01) : Math.exp(-Math.sign(deltaY) * 0.18))
    else pinchFont(deltaY)
  })
  v.on('external-link', openExternal)
  // selection toolbar / highlighter
  v.on('selectend', e => onSelectEnd(tab, e))
  v.on('pointerdown', hideSelbar)
  v.on('annotation-click', ({ id, rect }) => tab === active && rect && showSelbar(rect, { id }))
  if (v.type === 'pdf') {
    v.scroller.addEventListener('pointerup', e => { if (e.button === 0) setTimeout(() => onSelectEnd(tab, e), 0) })
    v.scroller.addEventListener('scroll', hideSelbar, { passive: true })
  }
  v.on('click', () => { closePopovers(); if (document.documentElement.classList.contains('reading')) toggleChrome() })
}

function activate(tab) {
  if (active && active !== tab) {
    active.host.classList.remove('active')
    active.el.classList.remove('active')
  }
  active = tab
  closeFind(true)
  hideSelbar()
  $('#home').classList.toggle('active', !tab)
  if (tab) {
    tab.host.classList.add('active')
    tab.el.classList.add('active')
    tab.el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
    windowApi.setTitle(`${tab.title} — Lumen Reader`)
    setTimeout(() => tab.viewer?.focus?.(), 50)
  } else {
    renderHome()
    windowApi.setTitle('Lumen Reader')
  }
  renderSidebar()
  updateChrome()
  return tab
}

function closeTab(tab) {
  const i = tabs.indexOf(tab)
  if (i < 0) return
  // a document that never finished loading has no position worth keeping
  const pos = !tab.loading && tab.viewer?.savedPosition?.()
  if (pos && tab.key) positions.set(tab.key, pos)
  tabs.splice(i, 1)
  tab.el.classList.add('leaving')
  setTimeout(() => tab.el.remove(), reduceMotion.matches ? 0 : 180)
  tab.host.classList.add('closing')
  setTimeout(() => { tab.viewer?.destroy(); tab.host.remove() }, 160)
  if (active === tab) activate(tabs[i] ?? tabs[i - 1] ?? null)
  saveSession()
}

const saveSession = () => session.set(tabs.filter(t => t.path).map(t => t.path))

// ---------------------------------------------------------------- toolbar / status
function updateChrome() {
  const v = active?.viewer
  const root = document.documentElement
  root.dataset.mode = !active ? 'home' : active.loading ? 'loading' : v.type
  root.classList.toggle('fixed-book', !!(v?.type === 'book' && v.isFixed))
  updateLocation()
  updateZoomLabel()
  $('#btn-spread').classList.toggle('on', settings.pdfSpread > 0)
  updateBookmarkBtn()
}

function updateLocation() {
  const loc = active?.loc
  const v = active?.viewer
  const input = $('#page-input')
  if (!loc || !v) {
    $('#st-chapter').textContent = ''
    $('#st-loc').textContent = ''
    $('#st-pct').textContent = ''
    $('#st-progress').value = 0
    input.value = ''
    $('#page-total').textContent = ''
    return
  }
  if (document.activeElement !== input) input.value = v.type === 'pdf' ? loc.label : Math.round(loc.fraction * 100) + '%'
  $('#page-total').textContent = v.type === 'pdf' ? `/ ${loc.total}` : ''
  input.style.width = Math.max(2, String(input.value).length + 0.5) + 'ch'
  $('#st-chapter').textContent = v.type === 'pdf' ? (active.title ?? '') : (loc.chapter ?? '')
  $('#st-loc').textContent = v.type === 'pdf' ? `Page ${loc.label} of ${loc.total}` : loc.label
  $('#st-pct').textContent = Math.round(loc.fraction * 100) + '%'
  const range = $('#st-progress')
  if (!range.matches(':active')) range.value = loc.fraction
  range.style.setProperty('--p', (loc.fraction * 100).toFixed(2) + '%')
  markThumb()
}

function updateZoomLabel() {
  const v = active?.viewer
  if (v?.type === 'pdf') $('#zoom-label').textContent = Math.round(v.scale * 100) + '%'
}

$('#page-input').addEventListener('focus', e => e.target.select())
$('#page-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    const v = active?.viewer, val = e.target.value.trim()
    if (v?.type === 'pdf') {
      const labels = v.viewer._pageLabels
      const byLabel = labels?.indexOf(val)
      v.goToPage(byLabel >= 0 ? byLabel + 1 : parseInt(val, 10))
    } else if (v) {
      const n = parseFloat(val)
      if (!isNaN(n)) v.goToFraction(Math.min(100, Math.max(0, n)) / 100)
    }
    e.target.blur()
  } else if (e.key === 'Escape') { e.target.blur(); updateLocation() }
  e.stopPropagation()
})
$('#page-input').addEventListener('blur', () => { active?.viewer?.focus?.(); updateLocation() })

const range = $('#st-progress')
range.addEventListener('input', () => {
  range.style.setProperty('--p', range.value * 100 + '%')
  $('#st-pct').textContent = Math.round(range.value * 100) + '%'
})
range.addEventListener('change', () => active?.viewer?.goToFraction(parseFloat(range.value)))

// ---------------------------------------------------------------- actions
const act = {
  open: async () => openSources(await pickFiles()),
  home: () => activate(null),
  next: () => active?.viewer?.next(),
  prev: () => active?.viewer?.prev(),
  first: () => active?.viewer?.first(),
  last: () => active?.viewer?.last(),
  zoomIn: () => zoomStep(1.15),
  zoomOut: () => zoomStep(1 / 1.15),
  fitWidth: () => active?.viewer?.type === 'pdf' && active.viewer.setZoom('page-width'),
  fitPage: () => active?.viewer?.type === 'pdf' ? active.viewer.setZoom('page-fit') : active?.viewer?.resetZoom?.(),
  actualSize: () => active?.viewer?.type === 'pdf' ? active.viewer.setZoom('1') : active?.viewer?.resetZoom?.(),
  rotate: (d = 90) => active?.viewer?.type === 'pdf' && active.viewer.rotate(d),
  spread: () => {
    settings.pdfSpread = settings.pdfSpread ? 0 : 1
    saveSettings()
    for (const t of tabs) if (t.viewer?.type === 'pdf') t.viewer.setSpread(settings.pdfSpread)
    updateChrome()
  },
  sidebar: () => toggleSidebar(),
  find: () => openFind(),
  theme: () => {
    settings.theme = THEMES[effectiveTheme()].dark ? (settings.lastLight ?? 'light') : 'dark'
    if (!THEMES[settings.theme].dark) settings.lastLight = settings.theme
    saveSettings(); applyTheme(); renderSettings()
  },
  fullscreen: () => toggleReading(),
  settings: () => togglePopover($('#settings-pop'), $('#btn-settings')),
  closeTab: () => active && closeTab(active),
  nextTab: d => {
    if (!tabs.length) return
    const i = active ? tabs.indexOf(active) : -1
    activate(tabs[(i + d + tabs.length) % tabs.length])
  },
  goto: () => { if (active) $('#page-input').focus() },
  bookmark: () => toggleBookmark(),
  highlight: () => active?.viewer?.selectionRect?.() ? addHighlight() : setHlMode(),
  define: () => defineSelection(),
}

const bind = (id, fn) => $('#' + id)?.addEventListener('click', () => fn())
bind('btn-home', act.home); bind('btn-newtab', act.open); bind('btn-open', act.open)
bind('btn-prev', act.prev); bind('btn-next', act.next)
bind('btn-zoom-in', act.zoomIn); bind('btn-zoom-out', act.zoomOut)
bind('btn-fit-width', act.fitWidth); bind('btn-fit-page', act.fitPage)
bind('btn-rotate', act.rotate); bind('btn-spread', act.spread)
bind('btn-sidebar', act.sidebar); bind('btn-search', act.find); bind('btn-theme', act.theme)
bind('btn-full', act.fullscreen); bind('btn-settings', act.settings)
bind('btn-bookmark', act.bookmark); bind('btn-hl', () => setHlMode())
$('#btn-hl-menu').addEventListener('click', e => { renderHlPop(); togglePopover($('#hl-pop'), e.currentTarget) })
bind('btn-font-inc', () => changeFont(1)); bind('btn-font-dec', () => changeFont(-1))
bind('win-min', windowApi.minimize); bind('win-max', windowApi.toggleMaximize); bind('win-close', windowApi.close)
$('#zone-left').addEventListener('click', act.prev)
$('#zone-right').addEventListener('click', act.next)
// the click zones sit above the book's edges; wheel and swipe there should still turn pages
for (const z of ['#zone-left', '#zone-right'])
  $(z).addEventListener('wheel', e => active?.viewer?.handleWheel?.(e), { passive: false })
$('.titlebar').addEventListener('dblclick', e => { if (e.target.hasAttribute('data-tauri-drag-region')) windowApi.toggleMaximize() })
windowApi.onResized(async () => document.documentElement.classList.toggle('maximized', await windowApi.isMaximized()))

$('#zoom-label').addEventListener('click', e => {
  const pop = $('#zoom-pop')
  pop.innerHTML = ''
  const items = [['Fit width', 'page-width'], ['Fit page', 'page-fit'], ['Automatic', 'auto'], null,
    ['50%', '0.5'], ['75%', '0.75'], ['100%', '1'], ['125%', '1.25'], ['150%', '1.5'], ['200%', '2'], ['300%', '3'], ['400%', '4']]
  for (const it of items) pop.append(it ? h('button', { onclick: () => { active?.viewer?.setZoom(it[1]); closePopovers() } }, it[0]) : h('hr'))
  togglePopover(pop, e.currentTarget)
})

function zoomStep(f) {
  const v = active?.viewer
  if (!v || active.loading) return
  if (v.type === 'pdf') v.zoomBy(f)
  else if (v.isFixed) v.zoomBy(f)
  else changeFont(f > 1 ? 1 : -1)
}

// Re-laying out a book is expensive, so live changes (pinch, sliders) are applied at most
// every 150 ms, with a final pass once they stop
let applyT = 0, applyPending = false
function applyBooksSoon() {
  if (applyT) { applyPending = true; return }
  for (const t of tabs) if (t.viewer?.type === 'book') t.viewer.applySettings()
  applyT = setTimeout(() => { applyT = 0; if (applyPending) { applyPending = false; applyBooksSoon() } }, 150)
}
const saveSettingsSoon = debounce(saveSettings, 400)
function setFontSize(n) {
  n = Math.max(10, Math.min(40, Math.round(n)))
  if (n === settings.fontSize) return
  settings.fontSize = n
  saveSettingsSoon()
  applyBooksSoon()
  renderSettings()
  toast(`Text size ${n}px`, 'mini')
}
function changeFont(d) { setFontSize(settings.fontSize + d) }
// touchpad pinch: text size follows the fingers; a mouse-wheel notch is one step
const pinchState = { base: 0, total: 0, last: 0 }
function pinchFont(deltaY) {
  const now = performance.now()
  if (Math.abs(deltaY) >= 50) { pinchState.last = 0; return changeFont(deltaY < 0 ? 1 : -1) }
  if (now - pinchState.last > 250) { pinchState.base = settings.fontSize; pinchState.total = 0 }
  pinchState.last = now
  pinchState.total += deltaY
  setFontSize(pinchState.base * Math.exp(-pinchState.total * 0.01))
}

// ---------------------------------------------------------------- reading mode
async function toggleReading(force) {
  const root = document.documentElement
  const on = force ?? !root.classList.contains('reading')
  root.classList.toggle('reading', on)
  root.classList.remove('chrome-peek')
  $('#btn-full').innerHTML = on ? icons.exitFull : icons.fullscreen
  await windowApi.setFullscreen(on).catch(() => {})
}
function toggleChrome() { document.documentElement.classList.toggle('chrome-peek') }
document.addEventListener('mousemove', e => {
  const root = document.documentElement
  if (!root.classList.contains('reading')) return
  root.classList.toggle('chrome-peek', e.clientY < 90 || (innerHeight - e.clientY) < 36)
})
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && !isTauri) toggleReading(false)
})

// ---------------------------------------------------------------- sidebar
let sideWidth = Math.max(200, Math.min(480, +localStorage.getItem('lumen.sideW') || 280))
document.documentElement.style.setProperty('--side-w', sideWidth + 'px')
function toggleSidebar(force) {
  const on = force ?? !document.documentElement.classList.contains('side-open')
  document.documentElement.classList.toggle('side-open', on)
  localStorage.setItem('lumen.side', on ? '1' : '0')
  if (on) { renderSidebar(); moveInk() }
}
if (localStorage.getItem('lumen.side') === '1') document.documentElement.classList.add('side-open')

{
  const res = $('#side-resizer')
  res.addEventListener('pointerdown', e => {
    res.setPointerCapture(e.pointerId)
    document.documentElement.classList.add('resizing')
    const move = ev => {
      sideWidth = Math.max(200, Math.min(520, ev.clientX))
      document.documentElement.style.setProperty('--side-w', sideWidth + 'px')
    }
    const up = () => {
      res.removeEventListener('pointermove', move)
      document.documentElement.classList.remove('resizing')
      localStorage.setItem('lumen.sideW', sideWidth)
    }
    res.addEventListener('pointermove', move)
    res.addEventListener('pointerup', up, { once: true })
  })
}

let currentPane = 'toc'
function showPane(name) {
  currentPane = name
  for (const b of $$('#side-tabs button')) b.classList.toggle('active', b.dataset.pane === name)
  for (const p of $$('.pane')) p.classList.toggle('active', p.dataset.pane === name)
  moveInk()
  if (name === 'pages') buildThumbs()
}
function moveInk() {
  const b = $(`#side-tabs button[data-pane="${currentPane}"]`)
  if (!b || !b.offsetWidth) return
  $('#side-ink').style.cssText = `left:${b.offsetLeft}px;width:${b.offsetWidth}px`
}
for (const b of $$('#side-tabs button')) b.addEventListener('click', () => showPane(b.dataset.pane))

function renderSidebar() {
  const toc = $('#pane-toc')
  toc.innerHTML = ''
  $('#pane-pages').innerHTML = ''
  if (active) active.thumbsBuilt = false
  if (currentPane === 'pages' && active?.viewer?.type !== 'pdf') showPane('toc')
  renderResults()
  renderMarks()
  if (!active || active.loading) return
  if (!active.toc?.length) {
    toc.append(h('div', { class: 'empty' }, h('div', { html: icons.toc }), 'This document has no table of contents'))
  } else {
    const build = (items, depth) => h('ul', { class: 'toc-list' }, items.map(item => {
      const hasKids = item.subitems?.length > 0
      const li = h('li', { class: depth < 1 && hasKids ? 'open' : '' })
      const row = h('div', { class: 'toc-row', style: `--d:${depth}`, title: item.label },
        hasKids ? h('button', { class: 'twisty', html: icons.right, onclick: e => { e.stopPropagation(); li.classList.toggle('open') } }) : h('span', { class: 'twisty-pad' }),
        h('span', { class: 'toc-label' }, item.label || 'Untitled'))
      row.addEventListener('click', () => {
        active.viewer.goToTocItem(item)
        if (innerWidth < 900) toggleSidebar(false)
      })
      row._item = item
      li.append(row)
      if (hasKids) li.append(build(item.subitems, depth + 1))
      return li
    }))
    toc.append(build(active.toc, 0))
    highlightToc()
  }
  if (currentPane === 'pages') buildThumbs()
  requestAnimationFrame(moveInk)
}

function highlightToc() {
  if (!active?.toc?.length || !document.documentElement.classList.contains('side-open')) return
  const rows = $$('#pane-toc .toc-row')
  let current
  if (active.viewer.type === 'book') {
    const href = active.viewer.tocHref
    current = rows.find(r => r._item.href === href)
  } else {
    // PDF: the last outline entry whose page <= current page (resolved lazily)
    resolvePdfTocPages().then(() => {
      const page = active?.loc?.page ?? 1
      let best
      for (const r of rows) if (r._item.page != null && r._item.page <= page && (!best || r._item.page >= best._item.page)) best = r
      markToc(rows, best)
    })
    return
  }
  markToc(rows, current)
}
function markToc(rows, current) {
  for (const r of rows) r.classList.toggle('current', r === current)
  if (current) {
    for (let li = current.parentElement?.parentElement?.closest('li'); li; li = li.parentElement?.closest('li')) li.classList.add('open')
    current.scrollIntoView({ block: 'nearest' })
  }
}
async function resolvePdfTocPages() {
  const tab = active
  if (!tab || tab.tocResolved) return tab?.tocResolved
  tab.tocResolved = (async () => {
    const pdf = tab.viewer.pdf
    const walk = async items => {
      for (const it of items ?? []) {
        try {
          let dest = typeof it.dest === 'string' ? await pdf.getDestination(it.dest) : it.dest
          if (Array.isArray(dest)) {
            const ref = dest[0]
            it.page = typeof ref === 'number' ? ref + 1 : (await pdf.getPageIndex(ref)) + 1
          }
        } catch { }
        await walk(it.subitems)
      }
    }
    await walk(tab.toc)
  })()
  return tab.tocResolved
}

// PDF page thumbnails, rendered lazily as they scroll into view
let thumbObserver
function buildThumbs() {
  const tab = active
  if (!tab || tab.viewer?.type !== 'pdf' || tab.thumbsBuilt) return
  tab.thumbsBuilt = true
  const pane = $('#pane-pages')
  pane.innerHTML = ''
  thumbObserver?.disconnect()
  thumbObserver = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting || e.target.dataset.done) continue
      e.target.dataset.done = 1
      const n = +e.target.dataset.page
      tab.viewer.renderThumb(n, 120).then(c => { e.target.querySelector('.thumb-img').append(c); e.target.classList.add('ready') }).catch(() => {})
    }
  }, { root: pane, rootMargin: '300px' })
  const grid = h('div', { class: 'thumbs' })
  for (let n = 1; n <= tab.viewer.total; n++) {
    const el = h('button', { class: 'thumb', 'data-page': n, onclick: () => tab.viewer.goToPage(n) },
      h('div', { class: 'thumb-img' }), h('span', {}, String(n)))
    grid.append(el)
    thumbObserver.observe(el)
  }
  pane.append(grid)
  markThumb()
}
function markThumb() {
  if (currentPane !== 'pages' || !active?.loc) return
  const p = active.loc.page
  for (const t of $$('.thumb.current')) t.classList.remove('current')
  const el = $(`.thumb[data-page="${p}"]`)
  el?.classList.add('current')
  el?.scrollIntoView({ block: 'nearest' })
}

// ---------------------------------------------------------------- find
const findbar = $('#findbar'), findInput = $('#find-input')
const findOpts = { caseSensitive: false, wholeWord: false }
let bookResults = [], bookResultIdx = -1, searchToken = 0

function openFind() {
  if (!active || active.loading) return
  findbar.classList.add('open')
  const sel = active.viewer.getSelectionText().trim()
  if (sel && sel.length < 80) findInput.value = sel
  findInput.focus(); findInput.select()
}
function closeFind(silent) {
  if (!findbar.classList.contains('open')) return
  findbar.classList.remove('open')
  findInput.blur()
  searchToken++
  for (const t of tabs) t.viewer?.clearFind?.()
  bookResults = []; bookResultIdx = -1
  if (active) active.results = null
  renderResults()
  setFindCount(null)
  if (!silent) active?.viewer?.focus?.()
}
function setFindCount(c) {
  const el = $('#find-count')
  if (!c) { el.textContent = ''; findbar.classList.remove('nomatch'); return }
  if (c.total != null) {
    el.textContent = c.total ? `${c.current} of ${c.total}` : (findInput.value ? 'No results' : '')
    findbar.classList.toggle('nomatch', !c.total && !!findInput.value && c.state !== 3)
  }
}
async function runFind(previous = false, again = false) {
  const q = findInput.value
  const v = active?.viewer
  if (!v) return
  if (v.type === 'pdf') return v.find(q, { again, previous, ...findOpts })
  // e-books: search whole book once, then cycle through results
  if (again && bookResults.length && active.results?.query === q) {
    bookResultIdx = (bookResultIdx + (previous ? -1 : 1) + bookResults.length) % bookResults.length
    v.select(bookResults[bookResultIdx].cfi)
    setFindCount({ current: bookResultIdx + 1, total: bookResults.length })
    markResult()
    return
  }
  const token = ++searchToken
  v.clearFind()
  bookResults = []; bookResultIdx = -1
  active.results = { query: q, groups: [], progress: 0 }
  if (!q.trim()) { renderResults(); setFindCount(null); return }
  $('#find-count').textContent = 'Searching…'
  if (!document.documentElement.classList.contains('side-open')) toggleSidebar(true)
  showPane('results')
  renderResults()
  for await (const r of v.search(q, findOpts)) {
    if (token !== searchToken) return
    if (r.progress != null) { active.results.progress = r.progress; updateResultsProgress(); continue }
    const group = { label: r.label, items: r.items.map(it => ({ ...it, idx: bookResults.length + r.items.indexOf(it) })) }
    bookResults.push(...r.items)
    active.results.groups.push(group)
    appendResultGroup(group)
    if (bookResultIdx < 0) { bookResultIdx = 0; v.select(bookResults[0].cfi); markResult() }
    setFindCount({ current: bookResultIdx + 1, total: bookResults.length })
  }
  active.results.progress = 1
  updateResultsProgress()
  setFindCount({ current: bookResultIdx + 1, total: bookResults.length })
}
const findLive = debounce(() => { if (active?.viewer?.type === 'pdf') runFind() }, 180)
findInput.addEventListener('input', findLive)
findInput.addEventListener('keydown', e => {
  e.stopPropagation()
  if (e.key === 'Enter') runFind(e.shiftKey, active?.viewer?.type === 'pdf' || active?.results?.query === findInput.value)
  else if (e.key === 'Escape') closeFind()
  else if (e.key === 'F3') { e.preventDefault(); runFind(e.shiftKey, true) }
})
bind('find-next', () => runFind(false, true))
bind('find-prev', () => runFind(true, true))
bind('find-close', () => closeFind())
for (const [id, k] of [['find-case', 'caseSensitive'], ['find-word', 'wholeWord']])
  bind(id, () => { findOpts[k] = !findOpts[k]; $('#' + id).classList.toggle('on', findOpts[k]); if (active?.results) active.results.query = null; runFind() })

function renderResults() {
  const pane = $('#pane-results')
  pane.innerHTML = ''
  const r = active?.results
  if (!r) {
    pane.append(h('div', { class: 'empty' }, h('div', { html: icons.search }),
      active?.viewer?.type === 'pdf' ? 'Use Ctrl+F to find text — matches are highlighted on the page' : 'Press Ctrl+F to search the whole book'))
    return
  }
  pane.append(h('div', { class: 'res-head' }, h('b', {}, `“${r.query}”`), h('span', { id: 'res-count' }), h('div', { class: 'res-progress' }, h('i'))))
  for (const g of r.groups) appendResultGroup(g)
  updateResultsProgress()
}
function appendResultGroup(g) {
  const pane = $('#pane-results')
  const box = h('div', { class: 'res-group' }, g.label ? h('div', { class: 'res-chapter' }, g.label) : null)
  for (const it of g.items) {
    const { pre, match, post } = it.excerpt ?? {}
    box.append(h('button', { class: 'res-item', 'data-idx': it.idx, html: `${esc(pre)}<mark>${esc(match)}</mark>${esc(post)}`,
      onclick: () => { bookResultIdx = it.idx; active.viewer.select(it.cfi); setFindCount({ current: it.idx + 1, total: bookResults.length }); markResult() } }))
  }
  pane.append(box)
}
function updateResultsProgress() {
  const r = active?.results
  const bar = $('.res-progress i')
  if (!r || !bar) return
  bar.style.width = (r.progress * 100) + '%'
  bar.parentElement.classList.toggle('done', r.progress >= 1)
  $('#res-count').textContent = `${bookResults.length} result${bookResults.length === 1 ? '' : 's'}`
}
function markResult() {
  for (const el of $$('.res-item.current')) el.classList.remove('current')
  const el = $(`.res-item[data-idx="${bookResultIdx}"]`)
  el?.classList.add('current')
  el?.scrollIntoView({ block: 'nearest' })
}

// ---------------------------------------------------------------- bookmarks & highlights
const saveMarks = tab => tab?.key && tab.marks && marks.set(tab.key, tab.marks)
const STYLE_LABEL = { highlight: 'Highlighter', underline: 'Marker pen' }

function currentBookmark() {
  const v = active?.viewer
  if (!v || active.loading || !active.marks) return null
  return active.marks.bookmarks.find(b => v.isBookmarked(b)) ?? null
}
function updateBookmarkBtn() {
  const on = !!currentBookmark()
  const btn = $('#btn-bookmark')
  if (btn.classList.contains('on') === on && btn.childElementCount) return
  btn.classList.toggle('on', on)
  btn.innerHTML = on ? icons.bookmarkOn : icons.bookmark
  btn.title = on ? 'Remove bookmark (B)' : 'Bookmark this page (B)'
}
function toggleBookmark() {
  const tab = active, v = tab?.viewer
  if (!v || tab.loading || !tab.marks) return
  const cur = currentBookmark()
  if (cur) {
    tab.marks.bookmarks = tab.marks.bookmarks.filter(b => b !== cur)
    toast('Bookmark removed', 'mini')
  } else {
    const target = v.bookmarkTarget()
    if (!target) return
    tab.marks.bookmarks.push({ id: uid(), ...target, created: Date.now() })
    toast('Bookmarked · ' + target.label, 'mini')
  }
  saveMarks(tab)
  updateBookmarkBtn()
  renderMarks()
}

// highlighter tool: colour, style and "always on" mode
let hlMode = false
function updateHlButton() {
  $('#btn-hl').classList.toggle('on', hlMode)
  $('#btn-hl').style.setProperty('--c', hlColor(settings.hlColor))
  $('#btn-hl').innerHTML = (settings.hlStyle === 'underline' ? icons.underline : icons.highlighter) + '<span class="hl-swatch"></span>'
  document.documentElement.classList.toggle('hl-mode', hlMode)
}
function setHlMode(on) {
  hlMode = on ?? !hlMode
  updateHlButton()
  if (hlMode) {
    // text already selected? mark it straight away
    if (active?.viewer?.selectionRect?.()) addHighlight()
    else toast(`${STYLE_LABEL[settings.hlStyle]} on: select text to mark it`, 'mini')
  }
}
function renderHlPop() {
  const pop = $('#hl-pop')
  pop.innerHTML = ''
  pop.append(
    h('div', { class: 'pop-title' }, 'Colour'),
    h('div', { class: 'swatches' }, Object.entries(HL_COLORS).map(([name, c]) => h('button', {
      class: settings.hlColor === name ? 'on' : '', style: `--c:${c}`, title: name[0].toUpperCase() + name.slice(1),
      onclick: () => { settings.hlColor = name; saveSettings(); updateHlButton(); renderHlPop() },
    }))),
    h('div', { class: 'pop-title' }, 'Style'),
    h('div', { class: 'seg' }, Object.entries(STYLE_LABEL).map(([k, label]) => h('button', {
      class: settings.hlStyle === k ? 'on' : '',
      onclick: () => { settings.hlStyle = k; saveSettings(); updateHlButton(); renderHlPop() },
    }, label))),
    h('label', { class: 'switch' }, h('span', {}, 'Mark every selection'),
      Object.assign(h('input', { type: 'checkbox', onchange: e => setHlMode(e.target.checked) }), { checked: hlMode }), h('i')),
  )
}

function addHighlight(color = settings.hlColor, style = settings.hlStyle) {
  const tab = active, v = tab?.viewer
  if (!v || tab.loading || !tab.marks) return
  const text = v.getSelectionText().replace(/\s+/g, ' ').trim()
  const base = { color, style, created: Date.now() }
  if (v.type === 'pdf') {
    const parts = v.selectionToHighlights()
    if (!parts.length) return toast('There is no text to highlight here', 'error')
    parts.forEach((p, i) => tab.marks.highlights.push({ id: uid(), ...base, ...p, text: i ? `${text} (continued)` : text }))
  } else {
    const sel = v.selectionToHighlight()
    if (!sel) return
    tab.marks.highlights = tab.marks.highlights.filter(x => x.cfi !== sel.cfi)
    tab.marks.highlights.push({ id: uid(), ...base, ...sel, label: tab.loc?.chapter ?? '', fraction: tab.loc?.fraction ?? 0 })
  }
  v.clearSelection()
  hideSelbar()
  commitHighlights(tab)
}
function updateHighlight(id, patch) {
  const tab = active
  const hl = tab?.marks?.highlights.find(x => x.id === id)
  if (!hl) return
  if (patch === null) tab.marks.highlights = tab.marks.highlights.filter(x => x !== hl)
  else Object.assign(hl, patch)
  commitHighlights(tab)
}
function commitHighlights(tab) {
  saveMarks(tab)
  tab.viewer.setHighlights(tab.marks.highlights)
  if (tab === active) renderMarks()
}

// floating bar over a selection / an existing highlight
const selbar = $('#selbar')
let selState = null
function hideSelbar() {
  if (!selbar.classList.contains('open')) return
  selbar.classList.remove('open')
  selState = null
}
function placeNear(el, rect, gap = 10) {
  const w = el.offsetWidth, hgt = el.offsetHeight
  const x = Math.max(8, Math.min(innerWidth - w - 8, (rect.left + rect.right) / 2 - w / 2))
  let y = rect.top - hgt - gap
  const below = y < 48
  if (below) y = Math.min(innerHeight - hgt - 8, rect.bottom + gap)
  el.style.left = x + 'px'
  el.style.top = Math.max(8, y) + 'px'
  el.classList.toggle('below', below)
}
function showSelbar(rect, state) {
  selState = state
  const hl = state.id ? active?.marks?.highlights.find(x => x.id === state.id) : null
  const style = hl?.style ?? settings.hlStyle
  const btn = (ic, title, fn, cls = '') => h('button', { class: 'icon-btn sm ' + cls, title, html: icons[ic], onclick: fn })
  selbar.innerHTML = ''
  selbar.append(
    h('div', { class: 'sel-colors' }, Object.entries(HL_COLORS).map(([name, c]) => h('button', {
      class: 'dot' + (hl?.color === name ? ' on' : ''), style: `--c:${c}`, title: (hl ? 'Change to ' : 'Highlight ') + name,
      onclick: () => {
        settings.hlColor = name; saveSettings(); updateHlButton()
        if (hl) { updateHighlight(hl.id, { color: name }); hideSelbar() } else addHighlight(name, style)
      },
    }))),
    h('span', { class: 'sep' }),
    btn('highlighter', 'Highlighter', () => setStyle('highlight'), style === 'highlight' ? 'on' : ''),
    btn('underline', 'Marker pen (underline)', () => setStyle('underline'), style === 'underline' ? 'on' : ''),
    h('span', { class: 'sep' }),
    btn('copy', 'Copy (Ctrl+C)', () => { copyText(hl?.text ?? active.viewer.getSelectionText()); hideSelbar() }),
    btn('dict', 'Define (D)', () => { const t = hl?.text ?? active.viewer.getSelectionText(); hideSelbar(); defineWord(t, rect) }),
    ...(hl ? [btn('trash', 'Delete highlight (Del)', () => { updateHighlight(hl.id, null); hideSelbar() }, 'danger')] : []),
  )
  function setStyle(s) {
    settings.hlStyle = s; saveSettings(); updateHlButton()
    if (hl) { updateHighlight(hl.id, { style: s }); hideSelbar() } else addHighlight(settings.hlColor, s)
  }
  selbar.classList.add('open')
  placeNear(selbar, rect)
}
function copyText(t) {
  t = (t ?? '').trim()
  if (!t) return
  navigator.clipboard?.writeText(t).then(() => toast('Copied', 'mini'), () => document.execCommand('copy'))
}
function onSelectEnd(tab, e) {
  if (tab !== active || tab.loading) return
  const v = tab.viewer
  const rect = v.selectionRect()
  if (rect) {
    if (hlMode) addHighlight()
    else showSelbar(rect, {})
  } else if (v.type === 'pdf' && e) {
    const hit = v.hitTest(e.clientX, e.clientY)
    if (hit) showSelbar(hit.rect, { id: hit.id })
  }
}
document.addEventListener('pointerdown', e => { if (!e.target.closest('.selbar')) hideSelbar() }, true)
selbar.addEventListener('mousedown', e => e.preventDefault()) // keep the text selection while clicking

// sidebar pane listing bookmarks and highlights
function renderMarks() {
  const pane = $('#pane-marks')
  pane.innerHTML = ''
  const tab = active, v = tab?.viewer
  if (!tab || tab.loading || !tab.marks) return
  const { bookmarks, highlights } = tab.marks
  const pct = f => Math.round((f ?? 0) * 100) + '%'
  const del = fn => h('button', { class: 'mark-x', title: 'Delete', html: icons.close, onclick: e => { e.stopPropagation(); fn() } })
  const head = (title, n, extra) => h('div', { class: 'marks-head' }, h('b', {}, title), h('span', {}, n ? String(n) : ''), h('div', { class: 'spacer' }), extra)

  const bms = [...bookmarks].sort((a, b) => (a.fraction ?? 0) - (b.fraction ?? 0))
  pane.append(head('Bookmarks', bms.length,
    h('button', { class: 'link', onclick: toggleBookmark }, currentBookmark() ? 'Remove this page' : '+ This page')))
  if (!bms.length) pane.append(h('div', { class: 'marks-empty' }, 'No bookmarks yet. Press ', h('kbd', {}, 'B'), ' to bookmark the current page.'))
  for (const b of bms) {
    pane.append(h('div', { class: 'mark-row bm' + (v.isBookmarked(b) ? ' current' : ''), title: b.label, onclick: () => v.goToBookmark(b) },
      h('span', { class: 'mark-ico', html: icons.bookmarkOn }),
      h('span', { class: 'mark-label' }, b.label),
      h('span', { class: 'mark-sub' }, v.type === 'pdf' ? '' : pct(b.fraction)),
      del(() => { tab.marks.bookmarks = tab.marks.bookmarks.filter(x => x !== b); saveMarks(tab); renderMarks(); updateBookmarkBtn() })))
  }

  const hls = [...highlights].sort(v.type === 'pdf'
    ? (a, b) => a.page - b.page || (b.rects[0]?.[3] ?? 0) - (a.rects[0]?.[3] ?? 0)
    : (a, b) => v.compare(a, b))
  pane.append(head('Highlights', hls.length))
  if (!hls.length) pane.append(h('div', { class: 'marks-empty' }, 'Select text to highlight it, or turn on the highlighter with ', h('kbd', {}, 'H'), '.'))
  for (const x of hls) {
    pane.append(h('div', { class: `mark-row hl ${x.style}`, style: `--c:${hlColor(x.color)}`, onclick: () => v.goToHighlight(x) },
      h('div', { class: 'mark-quote' }, h('span', {}, x.text || '…')),
      h('div', { class: 'mark-meta' }, v.type === 'pdf' ? `Page ${x.page}` : [x.label, pct(x.fraction)].filter(Boolean).join(' · ')),
      del(() => updateHighlight(x.id, null))))
  }
}

// ---------------------------------------------------------------- dictionary
const dictPop = $('#dict-pop')
const dictCache = new Map()
const stripHtml = s => new DOMParser().parseFromString(s ?? '', 'text/html').body.textContent.trim()
async function fetchJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' } })
  if (res.status === 404) return null
  if (!res.ok) throw new Error('HTTP ' + res.status)
  return res.json()
}
async function lookupFreeDictionary(word) {
  const data = await fetchJson('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word))
  if (!Array.isArray(data) || !data.length) return null
  const meanings = new Map()
  for (const e of data) for (const m of e.meanings ?? []) {
    const list = meanings.get(m.partOfSpeech) ?? []
    for (const d of m.definitions ?? []) list.push({ d: d.definition, ex: d.example })
    meanings.set(m.partOfSpeech, list)
  }
  const ph = data.flatMap(e => e.phonetics ?? [])
  return {
    word: data[0].word, phonetic: data.find(e => e.phonetic)?.phonetic ?? ph.find(p => p.text)?.text ?? '',
    audio: ph.find(p => p.audio)?.audio ?? '',
    meanings: [...meanings].map(([pos, defs]) => ({ pos, defs })), source: 'Free Dictionary API',
  }
}
async function lookupWiktionary(word, lang) {
  const data = await fetchJson('https://en.wiktionary.org/api/rest_v1/page/definition/' + encodeURIComponent(word.replace(/ /g, '_')))
  if (!data || typeof data !== 'object') return null
  const entries = data[lang] ?? data.en ?? Object.values(data).find(Array.isArray)
  if (!entries?.length) return null
  const meanings = entries.map(e => ({
    pos: e.partOfSpeech?.toLowerCase() ?? '',
    defs: (e.definitions ?? []).map(d => ({ d: stripHtml(d.definition), ex: d.parsedExamples?.[0]?.example ? stripHtml(d.parsedExamples[0].example) : d.examples?.[0] ? stripHtml(d.examples[0]) : '' }))
      .filter(d => d.d),
  })).filter(m => m.defs.length)
  if (!meanings.length) return null
  return { word, phonetic: '', audio: '', meanings, source: 'Wiktionary', language: entries[0].language }
}
async function lookupWord(word, lang) {
  const key = lang + ':' + word.toLowerCase()
  if (dictCache.has(key)) return dictCache.get(key)
  const variants = [...new Set([word, word.toLowerCase()])]
  let result = null, failed = 0, tries = 0
  for (const w of variants) {
    for (const fn of lang === 'en' && !/\s/.test(w) ? [lookupFreeDictionary, lookupWiktionary] : [lookupWiktionary]) {
      tries++
      try { result = await fn(w, lang) } catch (e) { console.warn(e); failed++ }
      if (result) break
    }
    if (result) break
  }
  if (!result && failed === tries) throw new Error('offline')
  dictCache.set(key, result)
  return result
}
async function defineWord(text, rect) {
  const word = (text ?? '').replace(/\s+/g, ' ').trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
  if (!word) return toast('Select a word to look it up', 'mini')
  if (word.split(' ').length > 4 || word.length > 60) return toast('Select a single word or a short phrase to look it up', 'error')
  rect ??= active?.viewer?.selectionRect?.() ?? { left: innerWidth / 2, right: innerWidth / 2, top: innerHeight / 3, bottom: innerHeight / 3 }
  const lang = (active?.viewer?.metadata?.language || 'en').slice(0, 2).toLowerCase()
  const wikt = h('button', { class: 'link', onclick: () => openExternal('https://en.wiktionary.org/wiki/' + encodeURIComponent(word.replace(/ /g, '_'))) },
    'Wiktionary', h('span', { html: icons.external }))
  const token = Symbol()
  dictPop._token = token
  dictPop.innerHTML = ''
  dictPop.append(h('div', { class: 'dict-head' }, h('b', {}, word)), h('div', { class: 'dict-loading' }, h('div', { class: 'spinner' }), 'Looking up…'))
  closePopovers()
  hideSelbar()
  dictPop.classList.add('open')
  placeNear(dictPop, rect)
  let r
  try { r = await lookupWord(word, lang) } catch {
    if (dictPop._token !== token) return
    dictPop.querySelector('.dict-loading').replaceWith(h('div', { class: 'dict-msg' },
      'Couldn’t reach the dictionary. Check your internet connection.'), h('div', { class: 'dict-foot' }, wikt))
    return
  }
  if (dictPop._token !== token) return
  dictPop.innerHTML = ''
  if (!r) {
    dictPop.append(h('div', { class: 'dict-head' }, h('b', {}, word)),
      h('div', { class: 'dict-msg' }, 'No definition found.'), h('div', { class: 'dict-foot' }, wikt))
  } else {
    const audio = r.audio ? h('button', { class: 'icon-btn sm', title: 'Pronounce', html: icons.speaker, onclick: () => new Audio(r.audio).play().catch(() => {}) }) : null
    dictPop.append(
      h('div', { class: 'dict-head' }, h('b', {}, r.word), r.phonetic ? h('span', { class: 'dict-ph' }, r.phonetic) : null, audio,
        r.language && r.language !== 'English' ? h('span', { class: 'dict-lang' }, r.language) : null),
      h('div', { class: 'dict-body' }, r.meanings.slice(0, 6).map(m => h('div', { class: 'dict-pos' },
        m.pos ? h('i', {}, m.pos) : null,
        h('ol', {}, m.defs.slice(0, 4).map(d => h('li', {}, d.d, d.ex ? h('q', {}, d.ex) : null)))))),
      h('div', { class: 'dict-foot' }, h('span', {}, r.source), wikt))
  }
  placeNear(dictPop, rect)
}
function defineSelection() {
  const v = active?.viewer
  if (!v || active.loading) return
  const rect = v.selectionRect?.()
  defineWord(v.getSelectionText(), rect)
}

// ---------------------------------------------------------------- popovers
function togglePopover(pop, anchor) {
  const open = pop.classList.contains('open')
  closePopovers()
  if (open) return
  if (pop.id === 'settings-pop') renderSettings()
  const r = anchor.getBoundingClientRect()
  pop.style.top = r.bottom + 8 + 'px'
  pop.classList.add('open')
  const w = pop.offsetWidth
  pop.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px'
  pop.style.transformOrigin = `${r.left + r.width / 2 - parseFloat(pop.style.left)}px -8px`
}
function closePopovers() {
  for (const p of $$('.popover.open')) {
    p.classList.remove('open')
    if (p.contains(document.activeElement)) { document.activeElement.blur(); active?.viewer?.focus?.() }
  }
}
document.addEventListener('pointerdown', e => {
  if (!e.target.closest('.popover, .selbar, #btn-settings, #zoom-label, #btn-hl-menu')) closePopovers()
})

// ---------------------------------------------------------------- settings
const ACCENTS = ['#6c5ce7', '#0a84ff', '#00a884', '#f39c12', '#e84393', '#e74c3c', '#596275']
function renderSettings() {
  const pop = $('#settings-pop')
  if (!pop.classList.contains('open') && pop.childElementCount) return
  const seg = (key, opts, onchange) => h('div', { class: 'seg' }, opts.map(([v, label]) =>
    h('button', { class: settings[key] === v ? 'on' : '', onclick: () => { settings[key] = v; saveSettings(); onchange?.(); renderSettings(true) } }, label)))
  const slider = (key, min, max, step, fmt) => {
    const out = h('output', {}, fmt(settings[key]))
    const input = h('input', { type: 'range', min, max, step, value: settings[key] })
    input.style.setProperty('--p', ((settings[key] - min) / (max - min) * 100) + '%')
    input.addEventListener('input', () => {
      settings[key] = +input.value; out.textContent = fmt(settings[key])
      input.style.setProperty('--p', ((settings[key] - min) / (max - min) * 100) + '%')
      applyBooksSoon()
    })
    input.addEventListener('change', saveSettings)
    return h('div', { class: 'slider' }, input, out)
  }
  const toggle = (key, label, onchange) => h('label', { class: 'switch' },
    h('span', {}, label),
    Object.assign(h('input', { type: 'checkbox', onchange: e => { settings[key] = e.target.checked; saveSettings(); onchange?.() } }), { checked: !!settings[key] }),
    h('i'))
  const applyBooks = () => { for (const t of tabs) if (t.viewer?.type === 'book') t.viewer.applySettings() }
  const row = (label, ...c) => h('div', { class: 'row' }, h('label', {}, label), ...c)

  pop.innerHTML = ''
  pop.append(
    h('h3', {}, 'Appearance'),
    row('Theme', seg('theme', [['system', 'Auto'], ['light', 'Light'], ['sepia', 'Sepia'], ['dark', 'Dark']], applyTheme)),
    row('Accent', h('div', { class: 'swatches' }, ACCENTS.map(c => h('button', {
      class: settings.accent === c ? 'on' : '', style: `--c:${c}`, title: c,
      onclick: () => { settings.accent = c; saveSettings(); applyTheme(); renderSettings(true) },
    })))),
    h('h3', {}, 'E-books'),
    row('Font', seg('fontFamily', [['original', 'Book'], ['serif', 'Serif'], ['sans', 'Sans']], applyBooks)),
    row('Size', slider('fontSize', 10, 40, 1, v => v + 'px')),
    row('Line spacing', slider('lineHeight', 1, 2.4, 0.05, v => v.toFixed(2))),
    row('Margins', slider('margin', 0, 120, 4, v => v + 'px')),
    row('Line width', slider('maxWidth', 400, 1400, 20, v => v + 'px')),
    row('Layout', seg('flow', [['paginated', 'Pages'], ['scrolled', 'Scroll']], applyBooks)),
    row('Columns', seg('columns', [[1, 'One'], [2, 'Two']], applyBooks)),
    toggle('justify', 'Justify text', applyBooks),
    toggle('animated', 'Page-turn animation', applyBooks),
    h('h3', {}, 'PDF'),
    toggle('pdfNight', 'Dark pages in dark theme', applyTheme),
    h('h3', {}, 'General'),
    toggle('restoreTabs', 'Reopen last documents on start'),
    h('div', { class: 'about' }, h('span', { html: icons.logo }), h('span', {}, `Lumen Reader ${__APP_VERSION__} · `, h('a', { href: '#', onclick: e => { e.preventDefault(); showShortcuts() } }, 'Keyboard shortcuts'))),
  )
}

// ---------------------------------------------------------------- home
function renderHome() {
  const home = $('#home')
  const list = recents.list()
  const hour = new Date().getHours()
  const greet = hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  home.innerHTML = ''
  const hero = h('div', { class: 'hero' },
    h('div', { class: 'hero-logo', html: icons.logo }),
    h('div', {}, h('h1', {}, greet), h('p', {}, list.length ? 'Pick up where you left off, or open something new.' : 'A tiny, fast reader for PDF, EPUB, MOBI and more.')),
    h('button', { class: 'btn primary', onclick: act.open, html: `${icons.open}<span>Open file</span><kbd>Ctrl O</kbd>` }))
  home.append(hero)
  if (!list.length) {
    home.append(h('div', { class: 'dropzone', onclick: act.open },
      h('div', { class: 'dz-ico', html: icons.book }),
      h('b', {}, 'Drag & drop books or documents here'),
      h('span', {}, FILE_EXTS.filter(e => !['azw', 'kf8', 'prc', 'fbz'].includes(e)).map(e => e.toUpperCase()).join(' · '))))
  } else {
    home.append(h('div', { class: 'home-head' }, h('h2', {}, 'Recent'),
      h('button', { class: 'link', onclick: () => { recents.clear(); renderHome() } }, 'Clear')))
    const grid = h('div', { class: 'grid' })
    list.forEach((r, i) => {
      const pct = Math.round((r.progress ?? 0) * 100)
      const card = h('div', { class: 'card', style: `--i:${Math.min(i, 16)}`, tabindex: 0, title: r.path ?? r.name },
        h('div', { class: 'cover' + (r.cover ? '' : ' placeholder'), 'data-fmt': r.format },
          r.cover ? h('img', { src: r.cover, alt: '', loading: 'lazy' }) : h('div', { class: 'ph' }, h('b', {}, (r.title || r.name).slice(0, 60))),
          h('span', { class: 'fmt' }, r.format),
          h('button', { class: 'card-x', title: 'Remove from list', html: icons.close, onclick: e => { e.stopPropagation(); recents.remove(r.key); card.classList.add('leaving'); setTimeout(renderHome, 200) } }),
          h('div', { class: 'bar' }, h('i', { style: `width:${pct}%` }))),
        h('div', { class: 'meta' },
          h('b', {}, r.title || r.name),
          h('span', {}, [r.author, pct ? pct + '%' : 'New'].filter(Boolean).join(' · '))))
      const open = async () => {
        if (!r.path) return toast('This file was opened from the browser — please open it again.', 'error')
        if (isTauri && !(await fileExists(r.path))) return toast('File not found — it may have been moved or deleted.', 'error')
        openOne({ path: r.path })
      }
      card.addEventListener('click', open)
      card.addEventListener('keydown', e => e.key === 'Enter' && open())
      grid.append(card)
    })
    home.append(grid)
  }
  home.append(h('div', { class: 'tips' },
    ...[['Ctrl O', 'Open'], ['Ctrl F', 'Find'], ['F9', 'Contents'], ['F11', 'Reading mode'], ['Ctrl D', 'Dark mode'], ['?', 'All shortcuts']]
      .map(([k, l]) => h('span', {}, h('kbd', {}, k), l))))
}

// ---------------------------------------------------------------- dialogs & toasts
function toast(msg, kind = '') {
  const box = $('#toasts')
  if (kind === 'mini') {
    // reuse the visible mini toast (e.g. while pinching) instead of stacking new ones
    const cur = box.querySelector('.toast.mini:not(.out)')
    if (cur) { cur.textContent = msg; clearTimeout(cur._t); cur._t = setTimeout(() => dismiss(cur), 1100); return }
  }
  const t = h('div', { class: 'toast ' + kind }, msg)
  box.append(t)
  t._t = setTimeout(() => dismiss(t), kind === 'mini' ? 1100 : 4200)
  function dismiss(el) { el.classList.add('out'); setTimeout(() => el.remove(), 300) }
}
function askPassword(msg) {
  return new Promise(resolve => {
    const dlg = $('#dlg')
    const input = h('input', { type: 'password', placeholder: 'Password', autofocus: true })
    dlg.innerHTML = ''
    const form = h('form', { method: 'dialog' }, h('h3', {}, 'Password required'), h('p', {}, msg), input,
      h('div', { class: 'actions' }, h('button', { class: 'btn', value: 'cancel' }, 'Cancel'), h('button', { class: 'btn primary', value: 'ok' }, 'Unlock')))
    dlg.append(form)
    dlg.onclose = () => resolve(dlg.returnValue === 'ok' ? input.value : null)
    dlg.showModal()
  })
}
function showShortcuts() {
  closePopovers()
  const dlg = $('#dlg')
  const rows = [
    ['Ctrl+O', 'Open file'], ['Ctrl+W', 'Close tab'], ['Ctrl+Tab', 'Next tab'], ['Ctrl+H', 'Home'],
    ['→ / PgDn / Space', 'Next page'], ['← / PgUp', 'Previous page'], ['Home / End', 'First / last page'],
    ['Ctrl+G', 'Go to page'], ['Ctrl+F', 'Find'], ['F3 / Shift+F3', 'Next / previous match'],
    ['+ / −', 'Zoom (PDF) · text size (books)'], ['Ctrl+0', 'Fit page'], ['Ctrl+1', 'Actual size'], ['Ctrl+2', 'Fit width'],
    ['Ctrl+6', 'Two-page view'], ['Ctrl+R', 'Rotate'], ['F9 / Ctrl+B', 'Contents sidebar'], ['F11 / F5', 'Reading mode'],
    ['Ctrl+D', 'Dark mode'], ['Ctrl+,', 'Settings'],
    ['B', 'Bookmark this page'], ['H', 'Highlight selection · highlighter on/off'], ['D', 'Look up selected word'],
    ['Del', 'Delete selected highlight'], ['Esc', 'Close popup · highlighter off'],
  ]
  dlg.innerHTML = ''
  dlg.append(h('form', { method: 'dialog', class: 'shortcuts' }, h('h3', {}, 'Keyboard shortcuts'),
    h('div', { class: 'kb-grid' }, rows.map(([k, l]) => [h('kbd', {}, k), h('span', {}, l)])),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary' }, 'Done'))))
  dlg.onclose = null
  dlg.showModal()
}

// ---------------------------------------------------------------- keyboard
function onKey(e) {
  const t = e.target
  if (t.matches?.('input:not([type=checkbox]):not([type=range]), textarea, select, [contenteditable]')) {
    if (!(e.ctrlKey && ['o', 'w', 'Tab'].includes(e.key))) return
  }
  if ($('#dlg').open) return
  const k = e.key, ctrl = e.ctrlKey || e.metaKey
  const v = active?.viewer
  const pdf = v?.type === 'pdf'
  const run = fn => { e.preventDefault(); fn() }
  if (ctrl) {
    switch (k.toLowerCase()) {
      case 'o': case 't': return run(act.open)
      case 'w': case 'f4': return run(act.closeTab)
      case 'tab': return run(() => act.nextTab(e.shiftKey ? -1 : 1))
      case 'pagedown': return run(() => act.nextTab(1))
      case 'pageup': return run(() => act.nextTab(-1))
      case 'f': return run(act.find)
      case 'g': return run(act.goto)
      case 'h': return run(act.home)
      case 'b': return run(act.sidebar)
      case 'd': return run(act.theme)
      case ',': return run(act.settings)
      case '=': case '+': return run(act.zoomIn)
      case '-': return run(act.zoomOut)
      case '0': return run(act.fitPage)
      case '1': return run(act.actualSize)
      case '2': return run(act.fitWidth)
      case '6': return run(act.spread)
      case 'r': return run(() => act.rotate(e.shiftKey ? -90 : 90))
      case 'p': case 's': case 'u': case 'j': return e.preventDefault() // block browser defaults
    }
    if (/^[3-9]$/.test(k) && tabs[+k - 1]) return run(() => activate(tabs[+k - 1]))
    return
  }
  switch (k) {
    case 'F5': case 'F11': return run(act.fullscreen)
    case 'F9': case 'F12': return run(act.sidebar)
    case 'F3': return run(() => { if (!findbar.classList.contains('open')) openFind(); else runFind(e.shiftKey, true) })
    case 'F7': case 'F1': return e.preventDefault()
    case 'Escape':
      if (selbar.classList.contains('open') || $('.popover.open')) return run(() => { hideSelbar(); closePopovers() })
      if (hlMode) return run(() => setHlMode(false))
      if (findbar.classList.contains('open')) return run(() => closeFind())
      if (document.documentElement.classList.contains('reading')) return run(() => toggleReading(false))
      return
    case '?': return run(showShortcuts)
  }
  if (!v || active.loading) return
  switch (k) {
    case 'ArrowRight': return run(act.next)
    case 'ArrowLeft': return run(act.prev)
    case 'n': return run(act.next)
    case 'p': return run(act.prev)
    case 'Home': return run(act.first)
    case 'End': return run(act.last)
    case '+': case '=': return run(act.zoomIn)
    case '-': return run(act.zoomOut)
    case 'r': return pdf && run(() => act.rotate(90))
    case 'b': case 'B': return run(act.bookmark)
    case 'h': case 'H': return run(act.highlight)
    case 'd': case 'D': return run(act.define)
    case 'Delete': if (selState?.id) return run(() => { updateHighlight(selState.id, null); hideSelbar() }); return
  }
  if (!pdf) {
    switch (k) {
      // reading order, so right-to-left books move forward too
      case 'ArrowDown': case 'PageDown': case 'j': return run(() => v.forwardPage())
      case 'ArrowUp': case 'PageUp': case 'k': return run(() => v.backPage())
      case ' ': return run(() => e.shiftKey ? v.backPage() : v.forwardPage())
    }
  } else if (k === 'j' || k === 'k') {
    return run(() => v.scroller.scrollBy({ top: k === 'j' ? 60 : -60 }))
  } else if (settings.pdfSpread === 0 && (k === 'PageDown' || k === 'PageUp' || k === ' ')) {
    if (t !== v.scroller && !v.scroller.contains(t)) return run(() => v.scrollBy((k === 'PageUp' || e.shiftKey) ? -0.9 : 0.9))
  }
}
document.addEventListener('keydown', onKey)

// Block browser-ish behaviours in the desktop app
if (isTauri) document.addEventListener('contextmenu', e => { if (!e.target.closest('input, textarea')) e.preventDefault() })
document.addEventListener('wheel', e => { if (e.ctrlKey && !e.target.closest('.pdf-scroll')) e.preventDefault() }, { passive: false })

// ---------------------------------------------------------------- drag & drop
const overlay = $('#drop-overlay')
const showDrop = on => overlay.classList.toggle('show', on)
const onDropped = paths => {
  const ok = paths.filter(p => FILE_EXTS.includes(extOf(p)))
  if (!ok.length) return toast('Unsupported file type', 'error')
  openPaths(ok)
}
if (!onDropPaths(onDropped, showDrop)) {
  let depth = 0
  addEventListener('dragenter', e => { if (e.dataTransfer?.types.includes('Files')) { depth++; showDrop(true) } })
  addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; showDrop(false) } })
  addEventListener('dragover', e => e.preventDefault())
  addEventListener('drop', e => {
    e.preventDefault(); depth = 0; showDrop(false)
    openSources([...e.dataTransfer.files].map(file => ({ file })))
  })
}

// ---------------------------------------------------------------- boot
applyTheme()
updateHlButton()
activate(null)
onOpenFiles(openPaths)
addEventListener('resize', debounce(moveInk, 100))
;(async () => {
  const launch = await takeLaunchFiles()
  const restore = settings.restoreTabs ? session.get() : []
  const all = [...new Set([...restore, ...launch])]
  if (isTauri && all.length) {
    const ok = []
    for (const p of all) if (await fileExists(p)) ok.push(p)
    await openPaths(ok)
    const want = launch.at(-1)
    if (want) { const t = tabs.find(t => t.path === want); if (t) activate(t) }
  }
  const url = new URLSearchParams(location.search).get('file')
  if (url) {
    const res = await fetch(url)
    openOne({ file: new File([await res.blob()], basename(new URL(url, location.href).pathname)) })
  }
})()

// Keep going after unexpected async failures (e.g. a broken section in a book), but log them
addEventListener('unhandledrejection', e => console.error('Unhandled:', e.reason))

// Expose for debugging / automation
globalThis.lumen = { tabs, act, openSources, get active() { return active } }
