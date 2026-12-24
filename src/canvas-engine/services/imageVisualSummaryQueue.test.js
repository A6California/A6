import { describe, expect, it } from 'vitest'
import {
  fetchableImageSrc,
  isCaptionableImageSrc,
  srcFingerprint,
} from './imageVisualSummaryQueue.js'

describe('isCaptionableImageSrc', () => {
  it('accepts durable local vault hrefs that used to be skipped', () => {
    expect(isCaptionableImageSrc('a6-asset://abc123')).toBe(true)
    expect(isCaptionableImageSrc('/a6-asset/abc123')).toBe(true)
  })

  it('accepts in-flight previews and remote blobs', () => {
    expect(isCaptionableImageSrc('data:image/png;base64,abc')).toBe(true)
    expect(isCaptionableImageSrc('https://blob.example/img.png')).toBe(true)
    expect(isCaptionableImageSrc('blob:http://localhost/preview')).toBe(true)
    expect(isCaptionableImageSrc('http://127.0.0.1:7340/a6-asset/abc')).toBe(true)
    expect(isCaptionableImageSrc('http://localhost:3000/a6-asset/abc')).toBe(true)
  })

  it('rejects non-image or remote-http sources', () => {
    expect(isCaptionableImageSrc('')).toBe(false)
    expect(isCaptionableImageSrc(null)).toBe(false)
    expect(isCaptionableImageSrc('http://example.com/img.png')).toBe(false)
    expect(isCaptionableImageSrc('file:///tmp/x.png')).toBe(false)
    expect(isCaptionableImageSrc('data:text/plain,hi')).toBe(false)
  })
})

describe('fetchableImageSrc', () => {
  it('rewrites a6-asset hrefs so the browser can fetch them', () => {
    expect(fetchableImageSrc('a6-asset://abc123')).toBe('/a6-asset/abc123')
    expect(fetchableImageSrc('/a6-asset/abc123')).toBe('/a6-asset/abc123')
    expect(fetchableImageSrc('data:image/png;base64,abc')).toBe('data:image/png;base64,abc')
  })

  it('returns empty for sources the queue must not fetch', () => {
    expect(fetchableImageSrc('http://169.254.169.254/latest')).toBe('')
    expect(fetchableImageSrc('ftp://x/y')).toBe('')
  })
})

describe('srcFingerprint', () => {
  it('is stable for short vault hrefs', () => {
    expect(srcFingerprint('a6-asset://abc123')).toBe(String('a6-asset://abc123'.length))
  })
})
