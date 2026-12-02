// Export PDF pages as a new PDF (with highlights and notes as real PDF annotations) or as images.
import { PDFDocument, PDFName, PDFArray, PDFHexString, PDFNumber } from 'pdf-lib'
import { hlColor } from './store.js'

/** Parse "1-3, 5, 8-" into a sorted list of page numbers within 1..total. */
export function parseRange(text, total) {
  const out = new Set()
  for (const part of String(text).split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*[-–]\s*(\d*)$/)
    if (m) {
      let a = m[1] ? +m[1] : 1, b = m[2] ? +m[2] : total
      if (a > b) [a, b] = [b, a]
      for (let n = Math.max(1, a); n <= Math.min(total, b); n++) out.add(n)
    } else if (/^\d+$/.test(part)) {
      const n = +part
      if (n >= 1 && n <= total) out.add(n)
    } else return null
  }
  return [...out].sort((a, b) => a - b)
}

/** Compact label for a page list: "3", "1-4", "1-3, 7" */
export function rangeLabel(pages) {
  const parts = []
  for (let i = 0; i < pages.length; i++) {
    let j = i
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++
    parts.push(i === j ? String(pages[i]) : `${pages[i]}-${pages[j]}`)
    i = j
  }
  return parts.join(', ')
}

const rgb = c => {
  const hex = hlColor(c).replace('#', '')
  return [0, 2, 4].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) / 255 * 1000) / 1000)
}
const n2 = v => Math.round(v * 100) / 100

/**
 * Build a PDF from some pages of the open document.
 * Pages are copied as they are (text, links and forms stay intact). If the file can't be
 * rewritten (e.g. it is encrypted), pages are rasterised instead.
 */
export async function exportPdf(viewer, pages, { marks = true, title = '', onProgress } = {}) {
  let doc, raster = false
  try {
    const src = await PDFDocument.load(await viewer.getData(), { updateMetadata: false })
    const all = pages.length === src.getPageCount() && pages.every((n, i) => n === i + 1)
    if (all) doc = src
    else {
      doc = await PDFDocument.create()
      const copied = await doc.copyPages(src, pages.map(n => n - 1))
      copied.forEach(p => doc.addPage(p))
      doc.setTitle(src.getTitle() || title)
      if (src.getAuthor()) doc.setAuthor(src.getAuthor())
    }
  } catch (e) {
    console.warn('Copying pages failed, rasterising instead:', e)
    raster = true
    doc = await PDFDocument.create()
    doc.setTitle(title)
    for (const [i, n] of pages.entries()) {
      onProgress?.(i, pages.length)
      const size = await viewer.pageSize(n)
      const canvas = await viewer.renderPage(n, 2, { marks })
      const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.9))
      const img = await doc.embedJpg(new Uint8Array(await blob.arrayBuffer()))
      const page = doc.addPage([size.width, size.height])
      page.drawImage(img, { x: 0, y: 0, width: size.width, height: size.height })
    }
  }
  doc.setProducer('Lumen Reader')
  doc.setModificationDate(new Date())
  if (marks && !raster) {
    const docPages = doc.getPages()
    pages.forEach((n, i) => {
      const page = docPages[i]
      for (const hl of viewer.highlights.filter(x => x.page === n)) addHighlight(doc, page, hl)
      for (const note of viewer.notes.filter(x => x.page === n)) addNote(doc, page, note)
    })
  }
  onProgress?.(pages.length, pages.length)
  return doc.save()
}

function pushAnnot(doc, page, dict) {
  const ctx = doc.context
  const ref = ctx.register(ctx.obj(dict))
  let annots = page.node.Annots()
  if (!(annots instanceof PDFArray)) {
    annots = ctx.obj([])
    page.node.set(PDFName.of('Annots'), annots)
  }
  annots.push(ref)
  return ref
}
const pdfDate = d => {
  const p = (v, l = 2) => String(v).padStart(l, '0')
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
}

function addHighlight(doc, page, hl) {
  if (!hl.rects?.length) return
  const ctx = doc.context
  const [r, g, b] = rgb(hl.color)
  const ul = hl.style === 'underline'
  const x1 = Math.min(...hl.rects.map(q => q[0])), y1 = Math.min(...hl.rects.map(q => q[1]))
  const x2 = Math.max(...hl.rects.map(q => q[2])), y2 = Math.max(...hl.rects.map(q => q[3]))
  const quads = hl.rects.flatMap(([a, c, d, e]) => [a, e, d, e, a, c, d, c].map(n2))
  let ops = ul ? `${r} ${g} ${b} rg\n` : `/GS0 gs ${r} ${g} ${b} rg\n`
  for (const [a, c, d, e] of hl.rects) {
    const h = e - c, t = ul ? Math.max(1, h * 0.08) : h
    ops += `${n2(a)} ${n2(c)} ${n2(d - a)} ${n2(t)} re f\n`
  }
  const ap = ctx.register(ctx.stream(ops, {
    Type: 'XObject', Subtype: 'Form', BBox: [x1, y1, x2, y2].map(n2),
    Resources: { ExtGState: { GS0: { Type: 'ExtGState', BM: 'Multiply', CA: 0.6, ca: 0.6 } } },
  }))
  pushAnnot(doc, page, {
    Type: 'Annot', Subtype: ul ? 'Underline' : 'Highlight',
    Rect: [x1, y1, x2, y2].map(n2), QuadPoints: quads,
    C: [r, g, b], CA: PDFNumber.of(ul ? 1 : 0.6), F: 4,
    T: PDFHexString.fromText('Lumen Reader'),
    Contents: PDFHexString.fromText(hl.note || ''),
    M: PDFHexString.fromText(pdfDate(new Date(hl.created || Date.now()))),
    AP: { N: ap },
  })
}

function addNote(doc, page, note) {
  const ctx = doc.context
  const [r, g, b] = rgb(note.color)
  const s = 20
  const ops = `${r} ${g} ${b} rg 0.25 0.25 0.25 RG 0.8 w\n1 4 18 15 re B\n1 4 m 5 0 l 8 4 l f\n` +
    `0.2 0.2 0.2 RG 1 w 4.5 15 m 15.5 15 l S 4.5 11.5 m 15.5 11.5 l S 4.5 8 m 12 8 l S\n`
  const ap = ctx.register(ctx.stream(ops, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, s, s] }))
  pushAnnot(doc, page, {
    Type: 'Annot', Subtype: 'Text', Name: 'Comment', Open: false,
    Rect: [note.x, note.y - s, note.x + s, note.y].map(n2),
    C: [r, g, b], F: 4 | 8 | 16, // print, no zoom, no rotate
    T: PDFHexString.fromText('Lumen Reader'),
    Contents: PDFHexString.fromText(note.text || ''),
    M: PDFHexString.fromText(pdfDate(new Date(note.created || Date.now()))),
    AP: { N: ap },
  })
}

/** Render pages to image blobs, one at a time. */
export async function* exportImages(viewer, pages, { format = 'png', dpi = 150, marks = true } = {}) {
  const type = format === 'jpeg' ? 'image/jpeg' : 'image/png'
  for (const n of pages) {
    const canvas = await viewer.renderPage(n, dpi / 72, { marks })
    const blob = await new Promise(r => canvas.toBlob(r, type, 0.92))
    canvas.width = canvas.height = 0 // release the memory now
    yield { page: n, blob }
  }
}
