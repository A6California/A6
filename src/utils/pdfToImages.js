/**
 * PDF.js is loaded only when a user imports a PDF. Rendering stays on-device.
 *
 * Use the legacy build. The modern build calls brand-new built-ins
 * (Uint8Array.prototype.toHex, Map.prototype.getOrInsertComputed) that an
 * older Chromium does not have: on Electron 36 (Chrome 136) every PDF failed
 * with "hashOriginal.toHex is not a function" while working in an up-to-date
 * browser. The legacy build ships polyfills for them, so it stays the choice
 * for whatever browser `a6 serve` is opened in.
 */
export const MAX_PAGES = 30
export const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024

async function openPdf(file) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default
  }
  const loading = pdfjs.getDocument({ data: await file.arrayBuffer() })
  return loading.promise
}

export async function pdfFileToImageBlobs(file, { maxPages = MAX_PAGES } = {}) {
  if (file.size > MAX_FILE_SIZE_BYTES) throw new Error('PDF too large')
  const pdf = await openPdf(file)
  const pages = []
  try {
    for (let index = 1; index <= Math.min(pdf.numPages, maxPages); index += 1) {
      const page = await pdf.getPage(index)
      const natural = page.getViewport({ scale: 1 })
      const scale = Math.min(1800 / Math.max(natural.width, natural.height), 2)
      const viewport = page.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.floor(viewport.width))
      canvas.height = Math.max(1, Math.floor(viewport.height))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Canvas renderer unavailable')
      await page.render({ canvasContext: context, viewport }).promise
      page.cleanup()
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob((value) => value ? resolve(value) : reject(new Error('Could not render PDF page')), 'image/jpeg', 0.9)
      })
      pages.push({ blob, w: canvas.width, h: canvas.height })
      canvas.width = 0
      canvas.height = 0
    }
    return { pages, numPages: pdf.numPages }
  } finally {
    // PDF.js 6 closes a document through its loading task (PDFDocumentProxy.destroy is gone).
    await pdf.loadingTask.destroy()
  }
}
