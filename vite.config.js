import { defineConfig } from 'vite'
import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url)))

// Copy the pdf.js CMaps + standard fonts (needed for CJK & non-embedded fonts)
// into the build so the app works fully offline.
const pdfAssets = () => ({
  name: 'pdfjs-assets',
  buildStart() {
    const src = resolve('node_modules/pdfjs-dist')
    const dst = resolve('public/pdfjs')
    if (existsSync(resolve(dst, 'cmaps'))) return
    mkdirSync(dst, { recursive: true })
    cpSync(resolve(src, 'cmaps'), resolve(dst, 'cmaps'), { recursive: true })
    cpSync(resolve(src, 'standard_fonts'), resolve(dst, 'standard_fonts'), { recursive: true })
    cpSync(resolve(src, 'iccs'), resolve(dst, 'iccs'), { recursive: true })
    // JPEG2000 / JBIG2 decoders (scanned documents) + colour management
    mkdirSync(resolve(dst, 'wasm'), { recursive: true })
    for (const f of ['openjpeg.wasm', 'jbig2.wasm', 'qcms_bg.wasm',
      'LICENSE_OPENJPEG', 'LICENSE_JBIG2', 'LICENSE_QCMS'])
      cpSync(resolve(src, 'wasm', f), resolve(dst, 'wasm', f))
  },
})

export default defineConfig({
  clearScreen: false,
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [pdfAssets()],
  server: { port: 1420, strictPort: true },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
    sourcemap: false,
  },
})
