// Thin abstraction over Tauri so the UI also runs in a normal browser (dev / preview).
export const isTauri = '__TAURI_INTERNALS__' in window

let core, win, dialog, event, opener
if (isTauri) {
  ;[core, win, dialog, event, opener] = await Promise.all([
    import('@tauri-apps/api/core'),
    import('@tauri-apps/api/window'),
    import('@tauri-apps/plugin-dialog'),
    import('@tauri-apps/api/event'),
    import('@tauri-apps/plugin-opener'),
  ])
}

export const FILE_EXTS = ['pdf', 'epub', 'mobi', 'azw', 'azw3', 'kf8', 'prc', 'fb2', 'fbz', 'cbz']

export const basename = p => p.split(/[\\/]/).pop()

/** Ask the user for files. Returns array of {path?, file?} sources. */
export async function pickFiles() {
  if (isTauri) {
    const res = await dialog.open({
      multiple: true,
      filters: [
        { name: 'Documents & e-books', extensions: FILE_EXTS },
        { name: 'PDF', extensions: ['pdf'] },
        { name: 'EPUB', extensions: ['epub'] },
        { name: 'Kindle (MOBI / AZW3)', extensions: ['mobi', 'azw', 'azw3', 'kf8', 'prc'] },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (!res) return []
    return [].concat(res).map(path => ({ path }))
  }
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.accept = FILE_EXTS.map(e => '.' + e).join(',')
    input.onchange = () => resolve([...input.files].map(file => ({ file })))
    input.click()
  })
}

/** Turn a source into a File object. */
export async function loadSource(src) {
  if (src.file) return src.file
  if (!isTauri) throw new Error('Opening by path requires the desktop app')
  const buf = await core.invoke('read_file', { path: src.path })
  return new File([buf], basename(src.path))
}

export const fileExists = path => isTauri ? core.invoke('file_exists', { path }) : Promise.resolve(false)
export const takeLaunchFiles = () => isTauri ? core.invoke('take_launch_files') : Promise.resolve([])

export function onOpenFiles(cb) {
  if (!isTauri) return
  event.listen('open-files', e => cb(e.payload))
}

export function onDropPaths(cb, onHover) {
  if (!isTauri) return false
  win.getCurrentWindow().onDragDropEvent(e => {
    const t = e.payload.type
    if (t === 'over' || t === 'enter') onHover(true)
    else if (t === 'leave') onHover(false)
    else if (t === 'drop') { onHover(false); cb(e.payload.paths) }
  })
  return true
}

export const windowApi = {
  minimize: () => isTauri && win.getCurrentWindow().minimize(),
  toggleMaximize: () => isTauri && win.getCurrentWindow().toggleMaximize(),
  close: () => isTauri ? win.getCurrentWindow().close() : window.close(),
  async setFullscreen(on) {
    if (isTauri) return win.getCurrentWindow().setFullscreen(on)
    if (on) await document.documentElement.requestFullscreen?.()
    else if (document.fullscreenElement) await document.exitFullscreen()
  },
  setTitle: t => { document.title = t; if (isTauri) win.getCurrentWindow().setTitle(t) },
  onResized(cb) { if (isTauri) win.getCurrentWindow().onResized(cb) },
  isMaximized: () => isTauri ? win.getCurrentWindow().isMaximized() : Promise.resolve(false),
}

export const openExternal = url => {
  if (!/^(https?|mailto):/i.test(url)) return
  if (isTauri) opener.openUrl(url)
  else window.open(url, '_blank', 'noopener')
}

/**
 * Ask where to save a file and write it. `data` is a Uint8Array or Blob.
 * Returns the chosen path (desktop) / file name (browser download), or null if cancelled.
 */
export async function saveFile(defaultName, data, filters = []) {
  if (isTauri) {
    const path = await dialog.save({ defaultPath: defaultName, filters })
    if (!path) return null
    await writeFile(path, data)
    return path
  }
  download(defaultName, data)
  return defaultName
}

/** Ask for a folder (desktop only). Returns its path, or null. */
export async function pickFolder() {
  if (!isTauri) return null
  const res = await dialog.open({ directory: true, multiple: false })
  return typeof res === 'string' ? res : null
}

export async function writeFile(path, data) {
  const bytes = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data
  await core.invoke('write_file', bytes, { headers: { path: encodeURIComponent(path) } })
}

export const joinPath = (dir, name) => dir.replace(/[\\/]+$/, '') + (dir.includes('\\') ? '\\' : '/') + name

function download(name, data) {
  const blob = data instanceof Blob ? data : new Blob([data])
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 10000)
}
