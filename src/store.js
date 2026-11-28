// Tiny persistence layer (WebView2 keeps localStorage in the app's data folder).
const safe = (fn, fallback) => { try { return fn() } catch { return fallback } }
const get = (k, d) => safe(() => JSON.parse(localStorage.getItem(k)) ?? d, d)
const set = (k, v) => safe(() => localStorage.setItem(k, JSON.stringify(v)))

const DEFAULT_SETTINGS = {
  theme: 'system',          // system | light | dark | sepia
  accent: '#6c5ce7',
  pdfNight: false,          // invert PDF pages in dark themes
  pdfSpread: 0,             // 0 none, 1 odd, 2 even
  fontSize: 18,
  lineHeight: 1.6,
  fontFamily: 'serif',      // serif | sans | dyslexic-friendly (system)
  margin: 48,
  maxWidth: 720,
  flow: 'paginated',        // paginated | scrolled
  columns: 2,
  justify: true,
  animated: true,
  restoreTabs: true,
  hlColor: 'yellow',        // last highlighter colour
  hlStyle: 'highlight',     // highlight | underline (marker pen)
}

export const settings = { ...DEFAULT_SETTINGS, ...get('lumen.settings', {}) }
export const saveSettings = () => set('lumen.settings', settings)

// Recent files: [{key, path?, name, title, author, format, cover, progress, opened}]
const MAX_RECENT = 40
export const recents = {
  list: () => get('lumen.recents', []),
  upsert(item) {
    const list = recents.list().filter(r => r.key !== item.key)
    const prev = get('lumen.recents', []).find(r => r.key === item.key) ?? {}
    list.unshift({ ...prev, ...item, opened: Date.now() })
    set('lumen.recents', list.slice(0, MAX_RECENT))
  },
  update(key, patch) {
    const list = recents.list()
    const i = list.findIndex(r => r.key === key)
    if (i < 0) return
    list[i] = { ...list[i], ...patch }
    set('lumen.recents', list)
  },
  remove(key) { set('lumen.recents', recents.list().filter(r => r.key !== key)) },
  clear() { set('lumen.recents', []) },
}

// Per-document reading position
export const positions = {
  get: key => get('lumen.pos.' + key, null),
  set: (key, v) => set('lumen.pos.' + key, v),
}

export const session = {
  get: () => get('lumen.session', []),
  set: v => set('lumen.session', v),
}

export const docKey = (name, size, path) => path ? 'p:' + path.toLowerCase() : `f:${name}:${size}`

// Per-document bookmarks and highlights: { bookmarks: [...], highlights: [...] }
export const marks = {
  get: key => {
    const m = get('lumen.marks.' + key, null) ?? {}
    return { bookmarks: m.bookmarks ?? [], highlights: m.highlights ?? [] }
  },
  set: (key, v) => (v.bookmarks.length || v.highlights.length)
    ? set('lumen.marks.' + key, v)
    : safe(() => localStorage.removeItem('lumen.marks.' + key)),
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)

// Highlighter / marker colours
export const HL_COLORS = {
  yellow: '#ffd43b', green: '#8ce99a', blue: '#74c0fc', pink: '#faa2c1', orange: '#ffa94d', purple: '#b197fc',
}
export const hlColor = name => HL_COLORS[name] ?? name ?? HL_COLORS.yellow
