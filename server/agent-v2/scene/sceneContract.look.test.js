import { describe, expect, it } from 'vitest'
import { buildSceneGraph } from './sceneContract.js'

describe('scene graph look fields', () => {
  it('reports the settings a person can change in the style bar', () => {
    const scene = buildSceneGraph({
      shapes: {
        sticky: { id: 'sticky', type: 'note', x: 0, y: 0, w: 160, h: 160, props: { variant: 'sticky', content: 'Hi', verticalAlign: 'top', textAlign: 'left' } },
        label: { id: 'label', type: 'text', x: 0, y: 200, w: 120, h: 40, props: { content: 'Label', textAlign: 'right' } },
        doc: { id: 'doc', type: 'document', x: 200, y: 0, w: 200, h: 160, props: { title: 'Paper', content: '<p>Body</p>', background: '#F3EDE2' } },
        photo: { id: 'photo', type: 'image', x: 420, y: 0, w: 160, h: 170, rotation: 90, props: { src: 'x', matteFrame: true, hairlineBorder: true } },
        box: { id: 'box', type: 'primitive', x: 0, y: 400, w: 100, h: 80, props: { geo: 'ellipse', fill: '#F5CA49', stroke: '#1F1F1F', dash: 'dashed', opacity: 0.4 } },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    })
    const byId = Object.fromEntries(scene.shapes.map((shape) => [shape.id, shape]))
    expect(byId.sticky.verticalAlign).toBe('top')
    expect(byId.sticky.textAlign).toBe('left')
    expect(byId.label.textAlign).toBe('right')
    expect(byId.doc.title).toBe('Paper')
    expect(byId.doc.background).toBe('#F3EDE2')
    expect(byId.photo.matteFrame).toBe(true)
    expect(byId.photo.hairlineBorder).toBe(true)
    expect(byId.photo.rotation).toBe(90)
    expect(byId.box.geo).toBe('ellipse')
    expect(byId.box.stroke).toBe('#1F1F1F')
    expect(byId.box.dash).toBe('dashed')
    expect(byId.box.opacity).toBe(0.4)

    const catalog = Object.fromEntries(scene.typeCatalog.map((entry) => [entry.type, entry.keyProps]))
    expect(catalog.note).toEqual(expect.arrayContaining(['verticalAlign', 'textAlign']))
    expect(catalog.document).toContain('background')
    expect(catalog.image).toEqual(expect.arrayContaining(['matteFrame', 'hairlineBorder', 'rotation']))
    expect(catalog.primitive).toEqual(expect.arrayContaining(['stroke', 'dash', 'opacity', 'geo']))
  })

  it('exposes captured image provenance (sourceUrl, imageUrl, captureKind) in standard and compact scene graphs', () => {
    const shapes = {
      captured: {
        id: 'cap-1',
        type: 'image',
        x: 0,
        y: 0,
        w: 300,
        h: 300,
        props: { src: 'a6-asset://abc', alt: 'Canvas tote' },
        meta: {
          visualSummary: 'Off-white canvas tote bag',
          page: {
            url: 'https://shop.mspc.jp/en/products/224050',
            imageUrl: 'https://shop.mspc.jp/cdn/shop/files/224050.jpg',
            kind: 'asset',
          },
        },
      },
      plain: {
        id: 'plain-1',
        type: 'image',
        x: 400,
        y: 0,
        w: 300,
        h: 300,
        props: { src: 'a6-asset://def' },
      },
    }
    const standard = buildSceneGraph({ shapes, camera: { x: 0, y: 0, zoom: 1 }, pages: {} }, { budget: 'standard' })
    const stdById = Object.fromEntries(standard.shapes.map((s) => [s.id, s]))
    expect(stdById['cap-1']).toMatchObject({
      sourceUrl: 'https://shop.mspc.jp/en/products/224050',
      imageUrl: 'https://shop.mspc.jp/cdn/shop/files/224050.jpg',
      captureKind: 'asset',
    })
    expect(stdById['plain-1'].sourceUrl).toBeUndefined()

    const compact = buildSceneGraph({ shapes, camera: { x: 0, y: 0, zoom: 1 }, pages: {} }, { budget: 'compact' })
    const cmpById = Object.fromEntries(compact.shapes.map((s) => [s.id, s]))
    expect(cmpById['cap-1'].sourceUrl).toBe('https://shop.mspc.jp/en/products/224050')
    expect(cmpById['plain-1'].sourceUrl).toBeUndefined()

    const signedQuery = 'sig=' + 'a'.repeat(250)
    const bounded = buildSceneGraph({
      shapes: {
        s1: {
          id: 's1',
          type: 'image',
          x: 0,
          y: 0,
          w: 200,
          h: 200,
          props: { src: 'a6-asset://xyz' },
          meta: {
            page: {
              url: 'https://shop.example/bag?utm_source=test',
              imageUrl: `https://cdn.example/photo.jpg?${signedQuery}`,
            },
          },
        },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    }, { budget: 'compact' })
    expect(bounded.shapes[0].sourceUrl).toBe('https://shop.example/bag')
    const stdBounded = buildSceneGraph({
      shapes: {
        s1: {
          id: 's1',
          type: 'image',
          x: 0,
          y: 0,
          w: 200,
          h: 200,
          props: { src: 'a6-asset://xyz' },
          meta: { page: { url: 'https://shop.example/bag', imageUrl: `https://cdn.example/photo.jpg?${signedQuery}` } },
        },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    }, { budget: 'standard' })
    expect(stdBounded.shapes[0].imageUrl).toBe('https://cdn.example/photo.jpg')
  })
})
