import { describe, expect, it } from 'vitest'
import { imageNamesBrief, normalizeImageHints, orderAssetCandidates } from './imageHints.js'

describe('image hints from the brief', () => {
  it('keeps only plain brief words', () => {
    expect(normalizeImageHints({ graphics: true, tokens: ['Crests', 'x', 'a b', 'kamon'] })).toEqual({ graphics: true, tokens: ['crests', 'kamon'] })
    expect(normalizeImageHints()).toEqual({ graphics: false, tokens: [] })
  })

  it('prefers an image whose alt, caption or file name names the brief', () => {
    const shirt = { url: 'https://on.example/img/tee-front.jpg', alt: 'Performance tee', score: 300_000 }
    const shoe = { url: 'https://on.example/img/cloud-6.jpg', alt: 'Cloud 6 sneaker, side view', score: 200_000 }
    const tiny = { url: 'https://on.example/img/sneaker-thumb.jpg', alt: 'sneaker', score: 20_000 }
    expect(imageNamesBrief(shoe, ['sneaker'])).toBe(true)
    expect(imageNamesBrief({ url: 'https://x.example/Japanese_crest_Tokugawa.png' }, ['crests'])).toBe(true)
    expect(imageNamesBrief({ url: 'https://x.example/a.jpg', near: 'Kamon of the Oda clan' }, ['kamon'])).toBe(true)
    const order = orderAssetCandidates([shirt, shoe, tiny], { tokens: ['sneaker', 'product'] }).map((item) => item.url)
    // The named shoe moves ahead of the bigger shirt; a thumbnail stays behind.
    expect(order).toEqual([shoe.url, shirt.url, tiny.url])
  })

  it('keeps crests and logos when the brief asks for graphics, and drops them otherwise', () => {
    const crest = { url: 'https://kamon.example/images/emblem/aoi.png', alt: 'Tokugawa crest', width: 190, height: 190, score: 36_100 }
    const strip = { url: 'https://kamon.example/banner.jpg', width: 1200, height: 200, score: 240_000 }
    expect(orderAssetCandidates([crest, strip], {})).toEqual([])
    expect(orderAssetCandidates([crest, strip], { graphics: true, tokens: ['crests'] })).toEqual([crest])
  })
})
