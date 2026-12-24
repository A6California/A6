import { describe, expect, it } from 'vitest'
import { clearPagePopups, consentButtonScore, isPopupLayer, pickConsentButton, popupLayerIds } from './capturePopups.js'

const layer = (over) => ({ id: 'l', position: 'fixed', dialog: false, cover: 0.2, top: 600, height: 300, text: '', ...over })

describe('cookie banners and pop-ups', () => {
  it('presses the most modest consent button: reject, then close; never accept or settings', () => {
    expect(consentButtonScore('Reject all')).toBe(4)
    expect(consentButtonScore('Use necessary cookies only')).toBe(4)
    expect(consentButtonScore('Close')).toBe(3)
    expect(consentButtonScore('Accept all cookies')).toBe(0)
    expect(consentButtonScore('Cookie settings')).toBe(0)
    expect(consentButtonScore('Manage preferences')).toBe(0)
    expect(consentButtonScore('Privacy policy')).toBe(0)
    const buttons = [
      { id: 'a', text: 'Accept all' },
      { id: 's', text: 'Customize' },
      { id: 'r', text: 'Reject all' },
    ]
    expect(pickConsentButton(buttons).id).toBe('r')
    expect(pickConsentButton([{ id: 'a', text: 'Accept' }, { id: 's', text: 'Settings' }])).toBeNull()
    expect(pickConsentButton([{ id: 's', text: 'Learn more' }])).toBeNull()
  })

  it('hides cookie bars, newsletter and discount pop-ups and open dialogs; keeps the site top bar', () => {
    expect(isPopupLayer(layer({ text: 'We use cookies to improve your experience. Accept' }))).toBe(true)
    expect(isPopupLayer(layer({ cover: 1, top: 0, height: 900, text: 'Get 10% off your first order. Sign up' }))).toBe(true)
    expect(isPopupLayer(layer({ dialog: true, position: 'static', cover: 0.1, text: 'Choose your country' }))).toBe(true)
    // Too small to matter, or a page shell with the whole page's text.
    expect(isPopupLayer(layer({ cover: 0.05, text: 'cookies' }))).toBe(false)
    expect(isPopupLayer(layer({ cover: 1, text: `privacy ${'word '.repeat(400)}` }))).toBe(false)
    // The sticky nav says "Sign up" but it is the site, not a pop-up; a top cookie bar still goes.
    expect(isPopupLayer(layer({ position: 'sticky', top: 0, height: 80, cover: 0.09, text: 'Product Pricing Sign up' }))).toBe(false)
    expect(isPopupLayer(layer({ top: 0, height: 80, cover: 0.09, text: 'This site uses cookies' }))).toBe(true)
    expect(isPopupLayer(layer({ position: 'static', text: 'cookies' }))).toBe(false)
    // A sticky plan header mid-page with a discount line is the page itself.
    expect(isPopupLayer(layer({ position: 'sticky', top: 120, height: 160, cover: 0.2, text: 'Pro Business+ Save 20% with yearly' }))).toBe(false)
    // A consent vendor's host goes whatever its size: its banner can be in a closed shadow root.
    expect(isPopupLayer({ id: 'v', vendor: true, text: '' })).toBe(true)
    expect(popupLayerIds([layer({ id: 'x', text: 'Subscribe to our newsletter' }), layer({ id: 'y', text: 'Chat' })])).toEqual(['x'])
  })

  it('clicks the chosen button, then hides what still covers the page, and never throws', async () => {
    const calls = []
    const page = {
      evaluate: async (fn, arg) => {
        calls.push(fn.name)
        if (fn.name === 'collectConsentButtons') return [{ id: 'cb', text: 'Reject all' }]
        if (fn.name === 'collectPopupLayers') return [layer({ id: 'p1', text: 'Sign up for 15% off' })]
        if (fn.name === 'hidePopupLayers') expect(arg).toEqual(['p1'])
        if (fn.name === 'clickMarkedButton') expect(arg).toBe('cb')
        return true
      },
      waitForTimeout: async () => {},
    }
    expect(await clearPagePopups(page, { settleMs: 0 })).toEqual({ clicked: 'Reject all', hidden: 1 })
    expect(calls).toEqual(['collectConsentButtons', 'clickMarkedButton', 'collectPopupLayers', 'hidePopupLayers'])
    const broken = { evaluate: async () => { throw new Error('gone') }, waitForTimeout: async () => {} }
    expect(await clearPagePopups(broken)).toEqual({ clicked: null, hidden: 0 })
  })

  it('goes back when a pressed button moved the page away', async () => {
    let url = 'https://a.example/pricing'
    const back = []
    const page = {
      url: () => url,
      evaluate: async (fn) => {
        if (fn.name === 'collectConsentButtons') return [{ id: 'cb', text: 'Close' }]
        if (fn.name === 'clickMarkedButton') url = 'https://a.example/elsewhere'
        if (fn.name === 'collectPopupLayers') return []
        return true
      },
      waitForTimeout: async () => {},
      goBack: async () => { back.push(url); url = 'https://a.example/pricing' },
    }
    await clearPagePopups(page, { settleMs: 0 })
    expect(back).toEqual(['https://a.example/elsewhere'])
    expect(url).toBe('https://a.example/pricing')
  })
})
