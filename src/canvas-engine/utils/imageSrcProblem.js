/** Why an image src cannot be placed. Null when https or a vault asset is fine. */

export const IMAGE_DATA_MAX_BYTES = 1_500_000

export function imageSrcProblem(src) {
  const value = String(src || '').trim()
  if (!value) {
    return { code: 'empty', message: 'This image has no source. Pass an https URL or an a6-asset:// vault file.' }
  }
  if (/^data:/i.test(value)) {
    const match = /^data:([^;,]+)(;base64)?,/i.exec(value)
    const mime = (match?.[1] || '').toLowerCase()
    const ok = mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/jpg' || mime === 'image/webp' || mime === 'image/gif'
    if (!ok) {
      return { code: 'type', message: `This image type (${mime || 'unknown'}) is not a png, jpeg, webp, or gif. The board will not save it.` }
    }
    const payload = value.slice(match?.[0].length || 0)
    const bytes = Math.ceil(payload.length * 0.75)
    if (bytes > IMAGE_DATA_MAX_BYTES) {
      const mb = (bytes / 1_000_000).toFixed(1)
      return { code: 'too-large', message: `This image is about ${mb} MB. The board rejects a data URL over 1.5 MB. Save it as a vault asset first.`, bytes }
    }
    return {
      code: 'data-url',
      bytes,
      message: 'This image is still a data URL. The board only saves a6-asset:// files, so this write would be rejected.',
    }
  }
  // The browser fetches vault files at /a6-asset/<hash>. Save rewrites that to a6-asset://.
  if (/^\/a6-asset\//i.test(value)) return null
  const filesystem = /^(file:|blob:)/i.test(value)
    || /^[A-Za-z]:\\/.test(value)
    || /^\/(Users|home|tmp|var|private|opt|Volumes|System|Applications)(\/|$)/.test(value)
  if (filesystem) {
    return { code: 'file', message: 'This image src is a local file path. The board cannot open it. Pass an https URL or an a6-asset:// vault file.' }
  }
  if (!/^a6-asset:\/\//i.test(value) && !/^https?:\/\//i.test(value)) {
    return { code: 'scheme', message: 'This image src is not an https URL or a vault asset (a6-asset://).' }
  }
  return null
}

export function missingGroupReason(parentId) {
  return `The tray or group "${parentId}" is not on this board.`
}
