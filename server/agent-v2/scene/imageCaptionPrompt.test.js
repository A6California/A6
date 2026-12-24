import { CAPABILITY } from '../access/capabilityPolicy.js'
import { describe, expect, it } from 'vitest'
import { buildSystemPrompt } from '../../../src/runtime/localPrompt.js'
import { buildSceneGraph } from './sceneContract.js'
import {
  IMAGE_CAPTION_INDEX_CHARS,
  buildImageCaptionIndexLines,
  computeImageSemanticCoverage,
  computeSummaryComplete,
  resolveImageCaption,
} from './imageCaptionPrompt.js'

/** Themes for a 27-sketch board — coarse clustering should need zero deep vision. */
const SKETCH_THEMES = [
  'pathway fork sketch',
  'pathway fork sketch',
  'pathway fork sketch',
  'compass rose sketch',
  'compass rose sketch',
  'compass rose sketch',
  'ladder climb sketch',
  'ladder climb sketch',
  'ladder climb sketch',
  'bridge crossing sketch',
  'bridge crossing sketch',
  'bridge crossing sketch',
  'seedling growth sketch',
  'seedling growth sketch',
  'seedling growth sketch',
  'constellation map sketch',
  'constellation map sketch',
  'constellation map sketch',
  'doorway threshold sketch',
  'doorway threshold sketch',
  'doorway threshold sketch',
  'river confluence sketch',
  'river confluence sketch',
  'river confluence sketch',
  'mountain trail sketch',
  'mountain trail sketch',
  'mountain trail sketch',
]

function makeImageShape(i, { caption = true, missing = false } = {}) {
  const id = `shape:sketch-${String(i + 1).padStart(2, '0')}`
  const theme = SKETCH_THEMES[i]
  return {
    id,
    type: 'image',
    x: (i % 9) * 220,
    y: Math.floor(i / 9) * 240,
    w: 200,
    h: 200,
    props: {
      src: missing ? undefined : `https://cdn.example.test/sketch-${i + 1}.png`,
      alt: `sketch ${i + 1}`,
    },
    meta: caption
      ? {
          visualSummary: `${theme} — ink study ${i + 1}`,
          visualSummaryAt: '2026-08-01T12:00:00.000Z',
        }
      : {},
  }
}

function buildTwentySevenImageStore(opts) {
  const shapes = {}
  for (let i = 0; i < 27; i += 1) {
    const s = makeImageShape(i, opts)
    shapes[s.id] = s
  }
  return {
    shapes,
    camera: { x: 0, y: 0, zoom: 1 },
    currentPageId: 'page-1',
    pages: { 'page-1': { name: 'Sketches' } },
    selectedIds: [],
  }
}

describe('imageCaptionPrompt (A6-303)', () => {
  it('projects bounded ID → short-caption context for all 27 cached images', () => {
    const scene = buildSceneGraph(buildTwentySevenImageStore({ caption: true }))
    const lines = buildImageCaptionIndexLines(scene.shapes)
    const captionLines = lines.filter((l) => l.startsWith('shape:sketch-'))

    expect(scene.shapeCount).toBe(27)
    expect(captionLines).toHaveLength(27)
    expect(lines.join('\n')).toContain('Caption coverage: 27/27 cached')

    for (const line of captionLines) {
      const caption = line.split(': ').slice(1).join(': ')
      expect(caption.length).toBeGreaterThan(0)
      expect(caption.length).toBeLessThanOrEqual(IMAGE_CAPTION_INDEX_CHARS)
      expect(line).not.toContain('(no cached caption')
    }

    // Prompt size evidence: caption block stays compact vs re-sending deep vision.
    const blockChars = lines.join('\n').length
    expect(blockChars).toBeLessThan(8_000)
  })

  it('marks only missing-caption images as eligible for deep inspection', () => {
    const store = buildTwentySevenImageStore({ caption: true })
    store.shapes['shape:sketch-14'].meta = {}
    const scene = buildSceneGraph(store)
    const lines = buildImageCaptionIndexLines(scene.shapes)
    const block = lines.join('\n')

    expect(block).toContain('shape:sketch-14: (no cached caption — eligible for see_image)')
    expect(block).toContain('Caption coverage: 26/27 cached; 1 missing')
    expect(block.match(/no cached caption/g)).toHaveLength(1)
  })

  it('computeSummaryComplete is false when any required image caption is missing', () => {
    const completeScene = buildSceneGraph(buildTwentySevenImageStore({ caption: true }))
    expect(computeSummaryComplete(completeScene)).toBe(true)
    expect(computeImageSemanticCoverage(completeScene)).toMatchObject({
      complete: true,
      imageCount: 27,
      captionedCount: 27,
      missingIds: [],
    })

    const store = buildTwentySevenImageStore({ caption: true })
    store.shapes['shape:sketch-03'].meta = {}
    const incomplete = buildSceneGraph(store)
    expect(computeSummaryComplete(incomplete)).toBe(false)
    expect(computeImageSemanticCoverage(incomplete).missingIds).toEqual(['shape:sketch-03'])
  })

  it('summaryComplete is false for compacted scenes even when captions exist', () => {
    const coverage = computeImageSemanticCoverage({
      _compacted: true,
      shapeCount: 10,
      shapes: [
        { id: 'shape:a', type: 'image', visualSummary: 'a cat' },
      ],
    })
    expect(coverage.complete).toBe(false)
  })

  it('buildSystemPrompt includes the caption map and image semantics guidance', () => {
    const scene = buildSceneGraph(buildTwentySevenImageStore({ caption: true }))
    const prompt = buildSystemPrompt({
      scene,
      capabilityAccess: { [CAPABILITY.BOARD_GLANCE]: true },
    })

    expect(prompt).toContain('### Image captions (cached — prefer for coarse themes)')
    expect(prompt).toContain('Caption coverage: 27/27 cached')
    expect(prompt).toContain('shape:sketch-01:')
    expect(prompt).toContain('shape:sketch-27:')
    // Em reads one image with glance on its id, and the prompt file says captions group many.
    expect(prompt).toContain('Captions are enough to group many images; don\'t open every one.')
    expect(prompt).toContain('call `glance` with target "shapeIds" and that one image\'s id; do not look at every image when captions cover the set')

    // Tier-0 non-focused index also surfaces captions (not bare [image] rows).
    expect(prompt).toMatch(/shape:sketch-01 \[image\].*"pathway fork sketch/)

    // Before/after size evidence (no image bytes / secrets): caption block ≪ 27× deep findings.
    const captionStart = prompt.indexOf('### Image captions (cached')
    const captionEnd = prompt.indexOf('### Other artifacts')
    const captionBlock = prompt.slice(captionStart, captionEnd > 0 ? captionEnd : undefined)
    expect(captionBlock.length).toBeGreaterThan(500)
    expect(captionBlock.length).toBeLessThan(8_000)
    // 27 deep see_image findings at ~800 chars each would be ~21k+; captions stay far below.
    expect(captionBlock.length).toBeLessThan(27 * 800)
  })

  it('resolveImageCaption reads standard visualSummary fields', () => {
    expect(resolveImageCaption({
      type: 'image',
      visualSummary: '  A quiet editorial reference.  ',
    })).toBe('A quiet editorial reference.')
  })
})
