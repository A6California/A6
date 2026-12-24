/** Resolve vault asset hrefs to same-origin URLs the browser can paint. */
export function resolveAssetSrc(src) {
  if (!src || typeof src !== 'string') return ''
  if (src.startsWith('a6-asset://')) {
    return `/a6-asset/${src.slice('a6-asset://'.length).split('?')[0]}`
  }
  return src
}

export function assetHrefFromUpload(data) {
  if (data?.href?.startsWith?.('a6-asset://')) return data.href
  if (data?.hash) return `a6-asset://${data.hash}`
  if (typeof data?.url === 'string' && data.url.startsWith('/a6-asset/')) {
    return `a6-asset://${data.url.slice('/a6-asset/'.length)}`
  }
  return data?.url || ''
}
