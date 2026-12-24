import { buildEditionStampOps } from './specimen.js'
import { normalizeEdition } from '../vault/editions.js'

/**
 * Default starter Editions in the exact same specimen format as user-created
 * ones. When a person has nothing on the canvas yet, Em clones a starter onto
 * the canvas with sample content tailored to their brief so they can see it,
 * tweak it directly, and save THAT as their Edition.
 */

const STARTERS = Object.freeze([
  {
    id: 'morning-page',
    name: 'Morning Page',
    summary: 'One clean warm-paper document (640×760, no shadow, no frame) with three quiet sections.',
    intent: 'A short morning brief from yesterday’s work, one worthwhile outside signal, and one decision question to read with coffee.',
    suggestedSchedule: { type: 'weekdays', time: '06:00' },
    destination: { kind: 'daily' },
    placement: { x: 120, y: 120 },
    specimen: {
      bounds: { w: 640, h: 760 },
      shapes: [
        {
          slotId: 's1',
          role: 'rewrite',
          type: 'document',
          dx: 0,
          dy: 0,
          w: 640,
          h: 760,
          parentSlotId: null,
          props: {
            title: 'Morning Page',
            content: '<h2>From yesterday</h2><p>What stayed open on your boards and deserves attention first.</p><h2>Worth reading</h2><ul><li>One sharp signal or paper matched to your brief, with source link.</li></ul><h2>One question</h2><p>The single choice that would move today forward.</p>',
            background: '#FBF8F4',
            shadow: false,
          },
          example: {
            title: 'Morning Page',
            text: 'From yesterday\nWhat stayed open on your boards and deserves attention first.\nWorth reading\nOne sharp signal or paper matched to your brief, with source link.\nOne question\nThe single choice that would move today forward.',
            headings: ['From yesterday', 'Worth reading', 'One question'],
            wordCount: 38,
          },
        },
      ],
    },
  },
  {
    id: 'studio-morning',
    name: 'Studio Morning',
    summary: 'A blush morning document on the left with a date header above and three blank priority stickies on the right ready for your own notes.',
    intent: 'A concise morning digest on the left, paired with today’s date and three blank stickies waiting for my top three priorities.',
    suggestedSchedule: { type: 'weekdays', time: '07:00' },
    destination: { kind: 'daily' },
    placement: { x: 120, y: 100 },
    specimen: {
      bounds: { w: 800, h: 680 },
      shapes: [
        {
          slotId: 's1',
          role: 'date',
          type: 'text',
          dx: 0,
          dy: 0,
          w: 360,
          h: 32,
          parentSlotId: null,
          props: {
            content: 'Wednesday, Nov 25',
            fontFamily: 'serif',
            fontSize: 22,
            fontWeight: 500,
            color: '#4A4644',
          },
          example: { text: 'Wednesday, Nov 25', wordCount: 3 },
        },
        {
          slotId: 's2',
          role: 'rewrite',
          type: 'document',
          dx: 0,
          dy: 44,
          w: 560,
          h: 636,
          parentSlotId: null,
          props: {
            title: 'Morning Brief',
            content: '<h2>Carry-over</h2><p>Two concrete threads left open from yesterday.</p><h2>Outside signal</h2><p>One timely reference or article matched to your brief.</p><h2>Question for today</h2><p>One sharp framing question before you dive in.</p>',
            background: '#FBF1EE',
            shadow: false,
          },
          example: {
            title: 'Morning Brief',
            text: 'Carry-over\nTwo concrete threads left open from yesterday.\nOutside signal\nOne timely reference or article matched to your brief.\nQuestion for today\nOne sharp framing question before you dive in.',
            headings: ['Carry-over', 'Outside signal', 'Question for today'],
            wordCount: 33,
          },
        },
        {
          slotId: 's3',
          role: 'keep',
          type: 'note',
          dx: 592,
          dy: 44,
          w: 208,
          h: 196,
          parentSlotId: null,
          props: { content: '', color: '#F5F3F1', variant: 'sticky', shadow: false },
          example: { wordCount: 0 },
        },
        {
          slotId: 's4',
          role: 'keep',
          type: 'note',
          dx: 592,
          dy: 264,
          w: 208,
          h: 196,
          parentSlotId: null,
          props: { content: '', color: '#FEF9C3', variant: 'sticky', shadow: false },
          example: { wordCount: 0 },
        },
        {
          slotId: 's5',
          role: 'keep',
          type: 'note',
          dx: 592,
          dy: 484,
          w: 208,
          h: 196,
          parentSlotId: null,
          props: { content: '', color: '#EEF4EF', variant: 'sticky', shadow: false },
          example: { wordCount: 0 },
        },
      ],
    },
  },
  {
    id: 'weekly-review',
    name: 'Weekly Review',
    summary: 'Two side-by-side documents (460×620 each, no frame): what moved this week on the left, open threads and next week on the right.',
    intent: 'A Friday review of what moved across my boards this week, what stayed open, and one clear focus for Monday.',
    suggestedSchedule: { type: 'weekly', daysOfWeek: [5], time: '16:00' },
    destination: { kind: 'daily' },
    placement: { x: 120, y: 120 },
    specimen: {
      bounds: { w: 952, h: 620 },
      shapes: [
        {
          slotId: 's1',
          role: 'rewrite',
          type: 'document',
          dx: 0,
          dy: 0,
          w: 460,
          h: 620,
          parentSlotId: null,
          props: {
            title: 'What moved',
            content: '<h2>Decisions made</h2><ul><li>Concrete call or milestone from this week.</li></ul><h2>Work shipped</h2><ul><li>Key piece finished or advanced.</li></ul>',
            background: '#FBF8F4',
            shadow: false,
          },
          example: {
            title: 'What moved',
            text: 'Decisions made\nConcrete call or milestone from this week.\nWork shipped\nKey piece finished or advanced.',
            headings: ['Decisions made', 'Work shipped'],
            wordCount: 16,
          },
        },
        {
          slotId: 's2',
          role: 'rewrite',
          type: 'document',
          dx: 492,
          dy: 0,
          w: 460,
          h: 620,
          parentSlotId: null,
          props: {
            title: 'Next week',
            content: '<h2>Still open</h2><ul><li>Unfinished thread to pick up Monday.</li></ul><h2>One thing to cut</h2><p>What can wait or drop cleanly.</p>',
            background: '#F6F2EA',
            shadow: false,
          },
          example: {
            title: 'Next week',
            text: 'Still open\nUnfinished thread to pick up Monday.\nOne thing to cut\nWhat can wait or drop cleanly.',
            headings: ['Still open', 'One thing to cut'],
            wordCount: 18,
          },
        },
      ],
    },
  },
  {
    id: 'evening-close',
    name: 'Evening Close',
    summary: 'One compact warm-sand card (440×320, lower-right) summarizing what you touched today plus one closing question.',
    intent: 'A quiet end-of-day note on what I touched today and one loose thread to park cleanly before tomorrow.',
    suggestedSchedule: { type: 'weekdays', time: '17:30' },
    destination: { kind: 'daily' },
    placement: { x: 560, y: 440 },
    specimen: {
      bounds: { w: 440, h: 320 },
      shapes: [
        {
          slotId: 's1',
          role: 'rewrite',
          type: 'document',
          dx: 0,
          dy: 0,
          w: 440,
          h: 320,
          parentSlotId: null,
          props: {
            title: 'Evening Close',
            content: '<h2>Touched today</h2><p>Two or three lines on where your energy actually went.</p><h2>Park for tomorrow</h2><p>One crisp reminder so you can close the laptop clean.</p>',
            background: '#F6F2EA',
            shadow: false,
          },
          example: {
            title: 'Evening Close',
            text: 'Touched today\nTwo or three lines on where your energy actually went.\nPark for tomorrow\nOne crisp reminder so you can close the laptop clean.',
            headings: ['Touched today', 'Park for tomorrow'],
            wordCount: 24,
          },
        },
      ],
    },
  },
])

export function listStarterEditions() {
  return STARTERS.map((starter) => ({
    id: starter.id,
    name: starter.name,
    summary: starter.summary,
    intent: starter.intent,
    suggestedSchedule: starter.suggestedSchedule,
    slots: starter.specimen.shapes.map((shape) => ({
      slotId: shape.slotId,
      type: shape.type,
      role: shape.role,
      title: shape.props?.title || null,
    })),
  }))
}

export function getStarterEdition(id) {
  const key = String(id || '').trim().toLowerCase()
  return STARTERS.find((starter) => starter.id === key) || null
}

/**
 * Build canvas create ops to stamp a starter Edition onto the live board as a
 * tweakable draft (optionally pre-filled with sample content tailored to the
 * person's brief).
 */
export function buildStarterPreviewOps(starter, {
  sampleSlots = {},
  existingShapes = {},
  placement = null,
} = {}) {
  const edition = normalizeEdition({
    id: `starter-${starter.id}`,
    name: starter.name,
    intent: starter.intent,
    destination: starter.destination,
    placement: placement || starter.placement,
    specimen: starter.specimen,
  })
  return buildEditionStampOps(edition, {
    slotValues: sampleSlots,
    existingShapes,
    placement: placement || undefined,
    updateInPlace: false,
    runDate: 'sample',
  })
}
