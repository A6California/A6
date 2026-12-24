/** MIME types used for HEIF/HEIC (Apple Photos, some Android cameras). */
export const HEIF_MIME_TYPES = [
  'image/heic',
  'image/heif',
  'image/heic-sequence',
  'image/heif-sequence',
]

/** File extensions that indicate HEIF even when the browser leaves type empty. */
export const HEIF_EXTENSIONS = ['.heic', '.heif', '.hif']

export function isHeifMime(mimeType = '') {
  const mime = String(mimeType).toLowerCase().split(';')[0].trim()
  return HEIF_MIME_TYPES.includes(mime)
}

export function isHeifExtension(fileName = '') {
  const lower = String(fileName).toLowerCase()
  return HEIF_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

/** True when the file is HEIF/HEIC by MIME type or extension. */
export function isHeifFile(file, itemType = '') {
  if (!file) return false
  const mime = (itemType || file.type || '').toLowerCase()
  return isHeifMime(mime) || isHeifExtension(file.name)
}

/** True for standard image MIME types and HEIF files (including empty type + .heic). */
export function isImageFile(file, itemType = '') {
  if (!file) return false
  const mime = (itemType || file.type || '').toLowerCase()
  if (mime.startsWith('image/')) return true
  if (isHeifFile(file, itemType)) return true
  return false
}

/** Best-effort MIME for uploads when the browser omits file.type. */
export function getImageMimeType(file, itemType = '') {
  const mime = (itemType || file?.type || '').toLowerCase().split(';')[0].trim()
  if (mime.startsWith('image/')) return mime
  if (isHeifExtension(file?.name)) return 'image/heic'
  return mime || 'application/octet-stream'
}
