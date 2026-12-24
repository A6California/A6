import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The modern PDF.js build calls Uint8Array.prototype.toHex, which an older
// Chromium lacks (Electron 36, Chrome 136): every import failed there with
// "Could not read this PDF". The legacy build carries the polyfills.
describe('PDF.js build used for import', () => {
  const source = readFileSync(new URL('./pdfToImages.js', import.meta.url), 'utf8')
  const imports = [...source.matchAll(/import\(\s*'(pdfjs-dist[^']*)'/g)].map((m) => m[1])

  it('loads both the library and its worker from the legacy build', () => {
    expect(imports).toEqual([
      'pdfjs-dist/legacy/build/pdf.mjs',
      'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url',
    ])
  })
})
