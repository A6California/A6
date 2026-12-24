/**
 * Client-side image compression utilities
 * Compresses images before storing them to reduce payload size for sync
 */

import { isHeifFile } from './imageFileTypes.js'

// Compression settings (matching sync limits)
const MAX_IMAGE_SIZE_BINARY = 1.5 * 1024 * 1024 // 1.5MB binary (~2MB base64)
const MAX_IMAGE_SIZE_BASE64 = 2 * 1024 * 1024 // 2MB base64
const MAX_IMAGE_DIMENSION = 2200 // Max width/height in pixels

// Import limits for the local vault. Assets are written to disk as-is, so the
// 1.5MB hosted-sync budget above does not apply: keep the original bytes and
// only shrink truly huge files that would make the canvas sluggish.
const IMPORT_KEEP_ORIGINAL_MAX_BINARY = 20 * 1024 * 1024 // 20MB
const IMPORT_MAX_DIMENSION = 4096
const IMPORT_MAX_SIZE_BINARY = 12 * 1024 * 1024 // 12MB

/**
 * Convert HEIF/HEIC to JPEG in the browser (Chrome/Firefox cannot decode HEIF in <img>).
 * Lazy-loads heic2any only when needed.
 * @param {File|Blob} file
 * @returns {Promise<File|Blob>}
 */
export async function normalizeImageFile(file) {
  if (!file || !isHeifFile(file)) return file

  try {
    const { default: heic2any } = await import('heic2any')
    const converted = await heic2any({
      blob: file,
      toType: 'image/jpeg',
      quality: 0.92,
    })
    const blob = Array.isArray(converted) ? converted[0] : converted
    if (!blob) {
      throw new Error('HEIF conversion returned empty result')
    }

    const baseName = (file.name || 'image').replace(/\.(heic|heif|hif)$/i, '')
    if (typeof File !== 'undefined' && file instanceof File) {
      return new File([blob], `${baseName}.jpg`, {
        type: 'image/jpeg',
        lastModified: file.lastModified,
      })
    }
    return blob
  } catch (error) {
    console.error('[ImageCompression] HEIF conversion failed:', error)
    throw new Error('This photo is HEIF format and could not be converted. Try exporting as JPEG from Photos, or use Safari.')
  }
}

function resolveOutputFormat(mimeType, blobType, allowTransparencyLoss) {
  const inputHasAlpha = blobType === 'image/png' || blobType === 'image/webp'
  const outputType = mimeType || (!allowTransparencyLoss && inputHasAlpha ? 'image/png' : 'image/jpeg')
  return { outputType, preserveTransparency: outputType === 'image/png' }
}

function fitDimensions(width, height, maxDimension) {
  if (width <= maxDimension && height <= maxDimension) return { width, height }
  const scale = maxDimension / Math.max(width, height)
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

function compressLosslessPng({ img, width, height, outputType, maxSizeBinary, originalSize, isResolved, fail, finish }) {
  const tryCompressPNG = (targetWidth, targetHeight) => {
    try {
      const pngCanvas = document.createElement('canvas')
      pngCanvas.width = targetWidth
      pngCanvas.height = targetHeight
      const pngCtx = pngCanvas.getContext('2d')
      if (!pngCtx) {
        fail('Canvas 2D context unavailable')
        return
      }
      pngCtx.drawImage(img, 0, 0, targetWidth, targetHeight)

      pngCanvas.toBlob((compressedBlob) => {
        if (isResolved()) return
        if (!compressedBlob) {
          fail('PNG compression returned null blob')
          return
        }
        if (compressedBlob.size > maxSizeBinary && targetWidth > 520 && targetHeight > 520) {
          const scale = 0.88
          tryCompressPNG(Math.round(targetWidth * scale), Math.round(targetHeight * scale))
          return
        }
        const originalSizeKB = originalSize / 1024
        const compressedSizeKB = compressedBlob.size / 1024
        if (compressedSizeKB < originalSizeKB) {
          console.log(`[ImageCompression] Compressed PNG ${originalSizeKB.toFixed(0)}KB → ${compressedSizeKB.toFixed(0)}KB (preserving transparency)`)
        }
        if (compressedBlob.size > maxSizeBinary) {
          console.warn(`[ImageCompression] PNG still exceeds size limit: ${compressedSizeKB.toFixed(0)}KB > ${(maxSizeBinary / 1024).toFixed(0)}KB`)
        }
        finish(compressedBlob)
      }, outputType)
    } catch (err) {
      fail('PNG compression failed', err)
    }
  }

  tryCompressPNG(width, height)
}

function compressLossyCanvas({ canvas, outputType, quality, maxSizeBinary, originalSize, isResolved, fail, finish }) {
  const tryCompress = (q) => {
    try {
      canvas.toBlob((compressedBlob) => {
        if (isResolved()) return
        if (!compressedBlob) {
          fail('Compression returned null blob')
          return
        }
        if (compressedBlob.size > maxSizeBinary && q > 0.45) {
          tryCompress(q - 0.05)
          return
        }
        const originalSizeKB = originalSize / 1024
        const compressedSizeKB = compressedBlob.size / 1024
        if (compressedSizeKB < originalSizeKB) {
          console.log(`[ImageCompression] Compressed ${originalSizeKB.toFixed(0)}KB → ${compressedSizeKB.toFixed(0)}KB`)
        }
        finish(compressedBlob)
      }, outputType, q)
    } catch (err) {
      fail('Compression failed', err)
    }
  }

  tryCompress(quality)
}

/**
 * Compress an image blob to fit within size limits
 * @param {Blob} blob - Image blob to compress
 * @param {Object} options - Compression options
 * @param {number} options.maxDimension - Max dimension (default: 1800)
 * @param {number} options.maxSizeBinary - Max binary size in bytes (default: 1.5MB)
 * @param {number} options.quality - Starting JPEG quality (default: 0.85)
 * @param {string} options.mimeType - Optional MIME type override (for when blob.type is unreliable)
 * @param {boolean} options.allowTransparencyLoss - Allow lossy fallback for PNG/WebP inputs (default false)
 * @returns {Promise<Blob|null>} Compressed blob or null if compression fails
 */
export async function compressImageBlob(blob, options = {}) {
  const normalizedBlob = await normalizeImageFile(blob)
  const {
    maxDimension = MAX_IMAGE_DIMENSION,
    maxSizeBinary = MAX_IMAGE_SIZE_BINARY,
    quality = 0.9,
    mimeType = null,
    allowTransparencyLoss = false,
  } = options

  return new Promise((resolve) => {
    const img = new Image()
    const url = URL.createObjectURL(normalizedBlob)
    let resolved = false

    // Add timeout to prevent hanging (15 seconds for uploads)
    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true
        URL.revokeObjectURL(url)
        console.warn('[ImageCompression] Compression timed out')
        resolve(null)
      }
    }, 15000)

    const cleanup = () => {
      if (!resolved) {
        resolved = true
        clearTimeout(timeout)
        URL.revokeObjectURL(url)
      }
    }

    const fail = (reason, err) => {
      if (resolved) return
      cleanup()
      if (err) console.warn(`[ImageCompression] ${reason}:`, err)
      else console.warn(`[ImageCompression] ${reason}`)
      resolve(null)
    }

    const finish = (compressedBlob) => {
      cleanup()
      resolve(compressedBlob)
    }

    const isResolved = () => resolved

    img.onload = () => {
      try {
        const rawW = img.naturalWidth || img.width
        const rawH = img.naturalHeight || img.height
        if (!(rawW > 0 && rawH > 0)) {
          fail('Decoded image has invalid dimensions')
          return
        }

        const { width, height } = fitDimensions(rawW, rawH, maxDimension)
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height

        const ctx = canvas.getContext('2d')
        if (!ctx) {
          fail('Canvas 2D context unavailable')
          return
        }
        ctx.drawImage(img, 0, 0, width, height)

        const { outputType, preserveTransparency } = resolveOutputFormat(
          mimeType,
          normalizedBlob.type,
          allowTransparencyLoss,
        )

        if (preserveTransparency) {
          compressLosslessPng({
            img, width, height, outputType, maxSizeBinary,
            originalSize: normalizedBlob.size, isResolved, fail, finish,
          })
          return
        }

        compressLossyCanvas({
          canvas, outputType, quality, maxSizeBinary,
          originalSize: normalizedBlob.size, isResolved, fail, finish,
        })
      } catch (err) {
        fail('Image decode/draw failed', err)
      }
    }

    img.onerror = () => fail('Image load error')

    img.src = url
  })
}

/**
 * Convert blob to base64 data URL
 * @param {Blob} blob - Blob to convert
 * @returns {Promise<string>} Base64 data URL
 */
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => resolve(reader.result)
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

/**
 * Compress and convert an image file to base64 data URL
 * This is the main function to use when uploading images
 * @param {File|Blob} file - Image file
 * @returns {Promise<string|null>} Compressed base64 data URL or null if processing fails
 */
export async function compressAndConvertImage(file) {
  let normalizedFile = null
  try {
    normalizedFile = await normalizeImageFile(file)

    // Skip compression for animated GIFs (preserve animation) and SVGs (preserve vector quality)
    if (normalizedFile.type === 'image/gif') {
      console.log('[ImageCompression] Skipping compression for GIF (preserving animation)')
      const dataUrl = await blobToDataUrl(normalizedFile)
      // Check if GIF is too large, but still return it (sync will handle it)
      if (dataUrl.length > MAX_IMAGE_SIZE_BASE64) {
        console.warn(`[ImageCompression] GIF is large (${(dataUrl.length / 1024).toFixed(0)}KB) but preserving animation`)
      }
      return dataUrl
    }
    
    if (normalizedFile.type === 'image/svg+xml') {
      console.log('[ImageCompression] Skipping compression for SVG (preserving vector quality)')
      const dataUrl = await blobToDataUrl(normalizedFile)
      // SVGs are typically small, but check size anyway
      if (dataUrl.length > MAX_IMAGE_SIZE_BASE64) {
        console.warn(`[ImageCompression] SVG is large (${(dataUrl.length / 1024).toFixed(0)}KB) but preserving vector quality`)
      }
      return dataUrl
    }

    // PNG and WebP get compressed as PNG to preserve transparency (JPEG would turn transparent pixels black)

    const dataUrl = await blobToDataUrl(normalizedFile)
    const base64SizeKB = dataUrl.length / 1024

    // Keep the original bytes unless the file is huge — re-encoding through a
    // canvas downscales PNGs and drops detail the user expects to keep.
    if (normalizedFile.size <= IMPORT_KEEP_ORIGINAL_MAX_BINARY) {
      return dataUrl
    }

    // Image is too large, need to compress
    console.log(`[ImageCompression] Compressing large image: ${(normalizedFile.size / 1024).toFixed(0)}KB binary (${base64SizeKB.toFixed(0)}KB base64)`)
    const compressedBlob = await compressImageBlob(normalizedFile, {
      maxDimension: IMPORT_MAX_DIMENSION,
      maxSizeBinary: IMPORT_MAX_SIZE_BINARY,
    })

    if (!compressedBlob) {
      console.warn('[ImageCompression] Compression failed, using original')
      // Return original even if too large - sync will handle it gracefully
      return dataUrl
    }

    // Convert compressed blob to base64
    const compressedDataUrl = await blobToDataUrl(compressedBlob)
    const compressedSizeKB = compressedDataUrl.length / 1024

    console.log(`[ImageCompression] Successfully compressed: ${base64SizeKB.toFixed(0)}KB → ${compressedSizeKB.toFixed(0)}KB`)
    return compressedDataUrl
  } catch (error) {
    console.error('[ImageCompression] Error processing image:', error)
    // Reuse the already-normalized file so HEIF conversion never runs twice.
    if (!normalizedFile) return null
    try {
      return await blobToDataUrl(normalizedFile)
    } catch (e) {
      console.error('[ImageCompression] Failed to convert file to data URL:', e)
      return null
    }
  }
}

/**
 * Fetch an external image, using server proxy as fallback for CORS issues
 * This is the key function for preventing canvas tainting!
 * 
 * @param {string} url - External image URL
 * @param {Object} options
 * @param {boolean} options.returnBase64 - Return base64 data URL instead of blob
 * @param {boolean} options.useProxyFirst - Try proxy first (for known CORS-blocked sites)
 * @returns {Promise<{blob: Blob, contentType: string} | {dataUrl: string}>}
 */
export async function fetchImageSafe(url, options = {}) {
  const { returnBase64 = false, useProxyFirst = false } = options
  
  // Skip if already a data URL
  if (url.startsWith('data:')) {
    if (returnBase64) {
      return { dataUrl: url }
    }
    // Convert data URL to blob
    const response = await fetch(url)
    return { blob: await response.blob(), contentType: response.headers.get('content-type') || 'image/png' }
  }
  
  // Known CORS-problematic domains - use proxy first
  const corsProblematic = [
    'pinterest.com', 'pinimg.com',
    'instagram.com', 'cdninstagram.com',
    'twitter.com', 'twimg.com',
    'x.com',
    'dribbble.com',
    'behance.net',
  ]
  const shouldTryProxyFirst = useProxyFirst || corsProblematic.some(d => url.includes(d))
  
  // Try direct fetch first (faster if CORS allows)
  if (!shouldTryProxyFirst) {
    try {
      const response = await fetch(url, {
        mode: 'cors',
        credentials: 'omit',
      })
      if (response.ok) {
        const contentType = response.headers.get('content-type') || 'image/png'
        if (returnBase64) {
          const blob = await response.blob()
          const dataUrl = await blobToDataUrl(blob)
          console.log('[fetchImageSafe] ✅ Direct fetch succeeded:', url.slice(0, 50))
          return { dataUrl }
        }
        console.log('[fetchImageSafe] ✅ Direct fetch succeeded:', url.slice(0, 50))
        return { blob: await response.blob(), contentType }
      }
    } catch (e) {
      console.log('[fetchImageSafe] Direct fetch failed, trying proxy...', e.message)
    }
  }
  
  // Fall back to server proxy
  try {
    if (returnBase64) {
      const proxyResponse = await fetch('/api/images/proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, returnBase64: true }),
      })
      if (!proxyResponse.ok) {
        const err = await proxyResponse.json().catch(() => ({}))
        throw new Error(err.error || `Proxy failed: ${proxyResponse.status}`)
      }
      const { dataUrl } = await proxyResponse.json()
      console.log('[fetchImageSafe] ✅ Proxy fetch succeeded (base64):', url.slice(0, 50))
      return { dataUrl }
    } else {
      // Get as streaming image
      const proxyUrl = `/api/images/proxy?url=${encodeURIComponent(url)}`
      const response = await fetch(proxyUrl)
      if (!response.ok) {
        throw new Error(`Proxy failed: ${response.status}`)
      }
      const contentType = response.headers.get('content-type') || 'image/png'
      console.log('[fetchImageSafe] ✅ Proxy fetch succeeded:', url.slice(0, 50))
      return { blob: await response.blob(), contentType }
    }
  } catch (e) {
    console.error('[fetchImageSafe] ❌ Both direct and proxy fetch failed:', url.slice(0, 50), e.message)
    throw new Error(`Failed to fetch image: ${e.message}`)
  }
}

// Export constants for use in other modules
export { MAX_IMAGE_SIZE_BINARY, MAX_IMAGE_SIZE_BASE64, MAX_IMAGE_DIMENSION }

