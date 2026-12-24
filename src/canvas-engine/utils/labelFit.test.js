import { describe, it, expect } from 'vitest'
import {
  LABEL_MIN_FONT_SIZE,
  LABEL_MAX_FONT_SIZE,
  estimateLabelWidth,
  fitLabelFontSize,
  fitUniformLabelFontSize,
  idealLabelFontSize,
  labelBoxFor,
  LABEL_EDIT_PROBE,
  LABEL_EDIT_START_MAX,
  fitEditingLabelFontSize,
  labelTextForFit,
  labelHeightAt,
  measureLabelWidth,
} from './labelFit'

/** Greedy wrap mirroring the CSS, used to assert the fit actually fits. */
function wrappedLines(label, fontSize, innerW) {
  const words = String(label).trim().split(/\s+/).filter(Boolean)
  if (!words.length) return 1
  const spaceW = measureLabelWidth(' ', fontSize)
  let lines = 1
  let lineW = 0
  for (const word of words) {
    const wordW = measureLabelWidth(word, fontSize)
    if (wordW > innerW) {
      const chunks = Math.max(1, Math.ceil(wordW / innerW))
      lines += lineW > 0 ? chunks : chunks - 1
      lineW = wordW % innerW || innerW
      continue
    }
    const next = lineW > 0 ? lineW + spaceW + wordW : wordW
    if (next > innerW) {
      lines += 1
      lineW = wordW
    } else {
      lineW = next
    }
  }
  return lines
}

function fitsInside(label, fontSize, w, h, geo = 'rectangle') {
  const box = labelBoxFor(geo, w, h)
  const lines = wrappedLines(label, fontSize, box.w)
  return labelHeightAt(lines, fontSize) <= box.h + 0.001
}

describe('measureLabelWidth', () => {
  it('is zero for empty text and grows with length', () => {
    expect(measureLabelWidth('', 20)).toBe(0)
    expect(measureLabelWidth('Management', 20)).toBeGreaterThan(measureLabelWidth('Man', 20))
  })

  it('scales linearly with font size, which the fit relies on', () => {
    const at50 = measureLabelWidth('Management', 50)
    const at100 = measureLabelWidth('Management', 100)
    expect(at100 / at50).toBeCloseTo(2, 1)
  })

  it('estimator distinguishes narrow and wide glyphs', () => {
    expect(estimateLabelWidth('lll', 100)).toBeLessThan(estimateLabelWidth('mmm', 100))
  })
})

describe('fitLabelFontSize', () => {
  // The reported bug: a theme tile in a staging tray showed "1. Man…".
  it('shrinks a worded label until it fits its tile', () => {
    const label = '1. Management'
    const size = fitLabelFontSize(label, 200, 130)
    expect(size).toBeLessThan(idealLabelFontSize(200, 130))
    expect(size).toBeGreaterThanOrEqual(LABEL_MIN_FONT_SIZE)
    expect(fitsInside(label, size, 200, 130)).toBe(true)
  })

  it('leaves a single glyph at the full box size, as before', () => {
    // The case the label was originally built for — a number in a circle.
    expect(fitLabelFontSize('3', 120, 120, 'ellipse')).toBe(idealLabelFontSize(120, 120))
    expect(fitLabelFontSize('7', 200, 200)).toBe(LABEL_MAX_FONT_SIZE)
  })

  it('never exceeds the box heuristic', () => {
    for (const [w, h] of [[80, 60], [200, 130], [400, 90], [1000, 1000]]) {
      expect(fitLabelFontSize('Risk', w, h)).toBeLessThanOrEqual(idealLabelFontSize(w, h))
    }
  })

  it('returns a size the label actually fits at, across many labels and boxes', () => {
    const labels = [
      '1. Management',
      '2. Youth voice',
      '3. Product judgement',
      '4. Risk & safeguarding',
      '5. Org design',
      '6. Narrative',
      'Governance and regulatory alignment across jurisdictions',
      'A',
      'Two words',
    ]
    const boxes = [[160, 100], [200, 130], [240, 160], [120, 120], [320, 80], [90, 220]]
    for (const label of labels) {
      for (const [w, h] of boxes) {
        const size = fitLabelFontSize(label, w, h)
        expect(size).toBeGreaterThanOrEqual(LABEL_MIN_FONT_SIZE)
        // Either it genuinely fits, or we bottomed out at the floor.
        if (size > LABEL_MIN_FONT_SIZE) {
          expect(fitsInside(label, size, w, h), `${label} @ ${w}x${h} (${size}px)`).toBe(true)
        }
      }
    }
  })

  it('keeps words whole rather than breaking them across lines', () => {
    // A narrow tile: breaking "safeguarding" mid-word reads worse than smaller type.
    const size = fitLabelFontSize('4. Risk & safeguarding', 152, 88)
    const box = labelBoxFor('rectangle', 152, 88)
    for (const word of '4. Risk & safeguarding'.split(' ')) {
      expect(measureLabelWidth(word, size), word).toBeLessThanOrEqual(box.w)
    }
  })

  it('still renders a single unbreakably long word instead of giving up', () => {
    const size = fitLabelFontSize('Kaufmannsdiplomprüfungsordnung', 90, 90)
    expect(size).toBeGreaterThanOrEqual(LABEL_MIN_FONT_SIZE)
    expect(size).toBeLessThanOrEqual(idealLabelFontSize(90, 90))
  })

  it('gives a tighter geo less room for the same label', () => {
    const args = ['Risk & safeguarding', 200, 200]
    const rect = fitLabelFontSize(...args, 'rectangle')
    const ellipse = fitLabelFontSize(...args, 'ellipse')
    const star = fitLabelFontSize(...args, 'star')
    expect(ellipse).toBeLessThanOrEqual(rect)
    expect(star).toBeLessThanOrEqual(ellipse)
  })

  it('bottoms out rather than throwing on a degenerate box', () => {
    expect(fitLabelFontSize('Anything', 0, 0)).toBe(LABEL_MIN_FONT_SIZE)
    expect(fitLabelFontSize('Anything', 4, 4)).toBe(LABEL_MIN_FONT_SIZE)
  })

  it('keeps the ceiling for an empty label so the editing caret stays stable', () => {
    expect(fitLabelFontSize('', 200, 130)).toBe(idealLabelFontSize(200, 130))
  })

  it('fits a multi-word draft much smaller than the empty ceiling', () => {
    const empty = fitLabelFontSize('', 100, 100, 'ellipse')
    const phrase = fitLabelFontSize('Hello World Today', 100, 100, 'ellipse')
    expect(empty).toBe(idealLabelFontSize(100, 100))
    expect(phrase).toBeLessThan(empty - 8)
  })

  it('uses the live draft while editing, and the committed label when idle', () => {
    expect(labelTextForFit('', 'Hello World Today', true)).toBe('Hello World Today')
    expect(labelTextForFit('1. Management', '1. Management extra', true)).toBe('1. Management extra')
    expect(labelTextForFit('1. Management', '', false)).toBe('1. Management')
    expect(labelTextForFit('', '   ', true)).toBe('')
  })

  it('starts an empty editor at a modest size so the placeholder fits', () => {
    const empty = fitEditingLabelFontSize('', '', 160, 160, 'ellipse')
    expect(empty).toBeLessThanOrEqual(LABEL_EDIT_START_MAX)
    expect(empty).toBeGreaterThanOrEqual(LABEL_MIN_FONT_SIZE)
    expect(empty).toBeLessThan(idealLabelFontSize(160, 160))
  })

  it('matches display size for a multi-word draft', () => {
    const phrase = 'Hello World Today'
    expect(fitEditingLabelFontSize(phrase, '', 100, 100, 'ellipse'))
      .toBe(fitLabelFontSize(phrase, 100, 100, 'ellipse'))
  })

  it('honours an explicit ceiling, which is how an override is applied', () => {
    expect(fitLabelFontSize('Risk', 400, 400, 'rectangle', 20)).toBeLessThanOrEqual(20)
  })
})

describe('fitUniformLabelFontSize', () => {
  // The founder's tray: six theme tiles of identical size, whose labels
  // individually fit at 32–48px. As peers they must share one size.
  const THEMES = [
    '1. Management',
    '2. Youth voice',
    '3. Product judgement',
    '4. Risk & safeguarding',
    '5. Org design',
    '6. Narrative',
  ]

  it('picks the size that every label in the set survives', () => {
    const uniform = fitUniformLabelFontSize(THEMES, 233, 132)
    const individually = THEMES.map(label => fitLabelFontSize(label, 233, 132))
    expect(uniform).toBe(Math.min(...individually))
    expect(new Set(individually).size).toBeGreaterThan(1) // they really do differ
    for (const label of THEMES) {
      expect(fitsInside(label, uniform, 233, 132), label).toBe(true)
    }
  })

  it('ignores blank labels rather than collapsing to the floor', () => {
    expect(fitUniformLabelFontSize(['Risk', '', null, '  '], 200, 130))
      .toBe(fitLabelFontSize('Risk', 200, 130))
  })

  it('falls back to the box size when nothing is labelled', () => {
    expect(fitUniformLabelFontSize([], 200, 130)).toBe(idealLabelFontSize(200, 130))
  })
})

describe('labelBoxFor', () => {
  it('gives a rectangle more usable room than a triangle', () => {
    expect(labelBoxFor('rectangle', 200, 200).w).toBeGreaterThan(labelBoxFor('triangle', 200, 200).w)
  })

  it('falls back to the rectangle box for an unknown geo', () => {
    expect(labelBoxFor('pentagon', 200, 200)).toEqual(labelBoxFor('rectangle', 200, 200))
  })

  it('gives a pill less vertical room than a rectangle', () => {
    expect(labelBoxFor('pill', 160, 64).h).toBeLessThan(labelBoxFor('rectangle', 160, 64).h)
  })

  it('gives an icon a short caption band', () => {
    expect(labelBoxFor('icon', 80, 80).h).toBeLessThan(labelBoxFor('rectangle', 80, 80).h)
  })

  it('gives a squircle slightly less room than a rectangle, but more than an ellipse', () => {
    const squircle = labelBoxFor('squircle', 200, 200).w
    expect(squircle).toBeLessThan(labelBoxFor('rectangle', 200, 200).w)
    expect(squircle).toBeGreaterThan(labelBoxFor('ellipse', 200, 200).w)
  })
})

describe('shapeLabelCeiling', () => {
  it('caps at the shape ceiling and ignores missing, empty or zero values', async () => {
    const { shapeLabelCeiling } = await import('./labelFit.js')
    expect(shapeLabelCeiling(18, 160, 80)).toBe(18)
    for (const v of [undefined, null, '', 0, -4, 'x']) expect(shapeLabelCeiling(v, 160, 80)).toBeUndefined()
  })
})
