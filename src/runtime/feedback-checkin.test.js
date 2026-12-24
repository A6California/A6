import { describe, expect, it } from 'vitest'
import { ANSWER_NOTE, feedbackCheckinEnabled, leadUserMessageWith, startFeedbackCheckin } from './feedback-checkin.js'

const kvWith = (value) => ({ get: async () => value, set: async () => null })

describe('the note that Em asked for feedback last turn', () => {
  it('goes ahead of the message, so the message is the last thing read', () => {
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'Redraw this picture.' }]
    expect(leadUserMessageWith(messages, ANSWER_NOTE)).toBe(true)
    expect(messages[1].content.startsWith(ANSWER_NOTE)).toBe(true)
    expect(messages[1].content.endsWith('Redraw this picture.')).toBe(true)
  })

  it('goes into the text of a message that also carries a picture', () => {
    const messages = [{ role: 'user', content: [{ type: 'text', text: 'Redraw this.' }, { type: 'image_url', image_url: { url: 'data:,' } }] }]
    leadUserMessageWith(messages, 'note')
    expect(messages[0].content[0].text).toBe('note\n\nRedraw this.')
  })

  it('is given once: nothing trails the message on the first round', async () => {
    const checkin = await startFeedbackCheckin({ kv: kvWith({ awaitingAnswer: true, askedAt: 1000 }), now: () => 2000 })
    expect(await checkin.answerNote()).toBe(ANSWER_NOTE)
    expect(await checkin.answerNote()).toBeNull()
  })

  it('leaves the messages alone when there is no note', () => {
    const messages = [{ role: 'user', content: 'Hello' }]
    expect(leadUserMessageWith(messages, null)).toBe(false)
    expect(messages[0].content).toBe('Hello')
  })
})

describe('feedbackCheckinEnabled', () => {
  it('defaults to off unless A6_FEEDBACK_CHECKIN is explicitly 1', () => {
    expect(feedbackCheckinEnabled({})).toBe(false)
    expect(feedbackCheckinEnabled({ A6_FEEDBACK_CHECKIN: '0' })).toBe(false)
    expect(feedbackCheckinEnabled({ A6_FEEDBACK_CHECKIN: 'true' })).toBe(false)
    expect(feedbackCheckinEnabled({ A6_FEEDBACK_CHECKIN: '1' })).toBe(true)
  })
})
