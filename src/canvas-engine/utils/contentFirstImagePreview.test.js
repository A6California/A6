import { describe, expect, it } from 'vitest'
import { getImageMatteCaption } from './imageFill.js'
import {
  cleanCaptionText,
  contentFirstFromCaption,
  extractVisibleTextPreview,
  getContentFirstImagePreview,
  refineVisualSummaryCaption,
} from './contentFirstImagePreview.js'

const STICKY_CAPTION =
  'A photo of a white sticky note with handwritten black ink text asking how we are guiding for PO experience and worrying about bad org dynamics'

const DETAILED = `IMAGE TYPE: Photo of a handwritten sticky note
VISIBLE TEXT: "How are we guiding for PO experience?" Top-level Meta value areas. "Worry: bad org dynamics"
STRUCTURE: Single note centered on a desk.
KEY CONTENT: Product-owner experience and org-dynamics concern.
VISUAL DETAILS: White paper, black ink.`

describe('contentFirstFromCaption', () => {
  it('leads with note meaning instead of photo/sticky framing (A6-310)', () => {
    const preview = contentFirstFromCaption(STICKY_CAPTION)
    expect(preview.toLowerCase()).toContain('how we are guiding for po experience')
    expect(preview.toLowerCase()).not.toMatch(/^a photo of/)
    expect(preview.toLowerCase()).not.toMatch(/^white sticky note/)
  })

  it('prefers quoted wording when present', () => {
    expect(
      contentFirstFromCaption('A photo of a sticky note that says "Worry: bad org dynamics" in ink'),
    ).toBe('Worry: bad org dynamics')
  })

  it('leaves non-note photos unchanged', () => {
    const caption = 'A photo of a sunset over a rocky coastline with orange clouds'
    expect(contentFirstFromCaption(caption)).toBe(caption)
  })
})

describe('extractVisibleTextPreview', () => {
  it('extracts leading VISIBLE TEXT quotes', () => {
    expect(extractVisibleTextPreview(DETAILED)).toBe(
      'How are we guiding for PO experience? · Worry: bad org dynamics',
    )
  })
})

describe('getContentFirstImagePreview / matte caption', () => {
  it('uses detailed OCR before truncating a medium-first caption', () => {
    const preview = getContentFirstImagePreview(
      {
        visualSummary: STICKY_CAPTION,
        visualSummaryDetailed: DETAILED,
      },
      100,
    )
    expect(preview.startsWith('How are we guiding for PO experience?')).toBe(true)
    expect(preview.toLowerCase()).not.toContain('a photo of')
  })

  it('rewrites medium-first captions when detailed text is not ready yet', () => {
    const preview = getContentFirstImagePreview({ visualSummary: STICKY_CAPTION }, 100)
    expect(preview.toLowerCase()).toContain('how we are guiding')
    expect(preview.toLowerCase()).not.toMatch(/^a photo of/)
  })

  it('honors explicit matte titles', () => {
    expect(
      getImageMatteCaption({
        props: { matteTitle: 'PO experience note' },
        meta: { visualSummary: STICKY_CAPTION },
      }),
    ).toBe('PO experience note')
  })

  it('getImageMatteCaption prefers content-first text under the 100-char budget', () => {
    const caption = getImageMatteCaption({
      props: {},
      meta: { visualSummary: STICKY_CAPTION, visualSummaryDetailed: DETAILED },
    })
    expect(caption.length).toBeLessThanOrEqual(100)
    expect(caption.startsWith('How are we guiding for PO experience?')).toBe(true)
  })
})

describe('refineVisualSummaryCaption', () => {
  it('rebuilds stored captions from detailed VISIBLE TEXT when still medium-first', () => {
    const refined = refineVisualSummaryCaption(STICKY_CAPTION, DETAILED, 440)
    expect(refined.toLowerCase()).toContain('how are we guiding for po experience?')
    expect(refined.toLowerCase()).toContain('worry: bad org dynamics')
    expect(refined.toLowerCase()).not.toMatch(/^a photo of/)
  })

  it('keeps already content-first captions', () => {
    const good = 'How are we guiding for PO experience? Worry: bad org dynamics'
    expect(refineVisualSummaryCaption(good, '', 440)).toBe(good)
  })
})

// Gemini often answers the detailed pass in markdown with numbered headings.
const MARKDOWN_DETAILED = `### 1. IMAGE TYPE
Color photograph (top-down still life).

### 2. VISIBLE TEXT
None.

### 3. STRUCTURE
A round stainless steel bowl on a gas stove grate.

### 4. KEY CONTENT
**Cherry tomatoes** on the vine, mostly orange with one large red tomato.`

const TOMATO_CAPTION = 'A stainless steel bowl of cherry tomatoes on the vine on a gas stove.'

describe('matte caption never shows analysis headings or markdown', () => {
  it('ignores a markdown analysis with no visible text and uses the short caption', () => {
    const caption = getImageMatteCaption({
      props: {},
      meta: { visualSummary: TOMATO_CAPTION, visualSummaryDetailed: MARKDOWN_DETAILED },
    })
    expect(caption).toBe(TOMATO_CAPTION)
  })

  it('returns no OCR preview when the detailed pass has no VISIBLE TEXT section', () => {
    expect(extractVisibleTextPreview('Color photograph of tomatoes in a bowl.')).toBe('')
    expect(extractVisibleTextPreview(MARKDOWN_DETAILED)).toBe('')
  })

  it.each(['None found.', 'N/A', 'No visible text.', 'There is no readable text in the image.', 'Nothing legible'])(
    'treats "%s" as no OCR',
    (phrase) => {
      expect(extractVisibleTextPreview(`IMAGE TYPE: Photo\nVISIBLE TEXT: ${phrase}\nSTRUCTURE: bowl`)).toBe('')
    },
  )

  it('reads VISIBLE TEXT from markdown headings and bullet lists', () => {
    const detailed = `**1. Image type:** Photo of a whiteboard
**2. Visible text:**
- "Ship the beta"
- "Q4 goals"
**3. Structure:** two columns`
    expect(extractVisibleTextPreview(detailed)).toBe('Ship the beta · Q4 goals')
  })

  it('cleans a stored caption that leaked analysis labels', () => {
    expect(cleanCaptionText('### 1. IMAGE TYPE · Color photograph (top-down still life).')).toBe(
      'Color photograph (top-down still life)',
    )
    const collapsed = MARKDOWN_DETAILED.replace(/\s+/g, ' ')
    const caption = getImageMatteCaption({ props: {}, meta: { visualSummary: collapsed } })
    expect(caption).toBe('Cherry tomatoes on the vine, mostly orange with one large red tomato')
  })

  it('strips markdown but keeps ordinary prose that mentions a section word', () => {
    expect(cleanCaptionText('**Cherry tomatoes** in a *steel* bowl')).toBe('Cherry tomatoes in a steel bowl')
    const prose = 'The structure of an old bridge: steel arches at dusk'
    expect(cleanCaptionText(prose)).toBe(prose)
  })
})
