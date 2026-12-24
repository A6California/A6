import { describe, expect, it } from 'vitest'
import {
  isShadowableShapeType,
  normalizeShadowProp,
  shadowIsOn,
  shapeCastsExportShadow,
} from './noteShadow.js'

describe('note and document shadow', () => {
  it('coerces the words Em sends into the boolean the canvas stores', () => {
    expect(normalizeShadowProp(false)).toBe(false)
    expect(normalizeShadowProp(true)).toBe(true)
    expect(normalizeShadowProp('off')).toBe(false)
    expect(normalizeShadowProp('false')).toBe(false)
    expect(normalizeShadowProp('none')).toBe(false)
    expect(normalizeShadowProp('on')).toBe(true)
    expect(normalizeShadowProp('nope')).toBeUndefined()
    expect(normalizeShadowProp(undefined)).toBeUndefined()
  })

  it('treats a missing shadow as on', () => {
    expect(shadowIsOn(undefined)).toBe(true)
    expect(shadowIsOn(false)).toBe(false)
    expect(shadowIsOn('off')).toBe(false)
    expect(isShadowableShapeType('note')).toBe(true)
    expect(isShadowableShapeType('document')).toBe(true)
    expect(isShadowableShapeType('text-document')).toBe(true)
    expect(isShadowableShapeType('text')).toBe(false)
  })

  it('skips the export shadow when a note or document has shadow off', () => {
    expect(shapeCastsExportShadow({ type: 'note', props: { variant: 'sticky' } })).toBe(true)
    expect(shapeCastsExportShadow({ type: 'note', props: { variant: 'card', shadow: false } })).toBe(false)
    expect(shapeCastsExportShadow({ type: 'document', props: { shadow: 'off' } })).toBe(false)
    expect(shapeCastsExportShadow({ type: 'image', props: { matteFrame: true } })).toBe(true)
    expect(shapeCastsExportShadow({ type: 'text', props: { shadow: false } })).toBe(true)
  })
})
