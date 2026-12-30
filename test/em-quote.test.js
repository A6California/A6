import { describe, expect, it } from 'vitest'
import { PUT_ON_BOARD_ASK, QUOTE_MAX, cleanQuote, quoteMessage, splitQuote } from '../src/services/emQuote.js'

describe('Em quotes', () => {
  it('puts the picked text above the message as a Markdown quote', () => {
    expect(quoteMessage('ideation as an extended process', 'Say more?')).toBe('> ideation as an extended process\n\nSay more?')
  })

  it('quotes every line, blank lines included', () => {
    expect(quoteMessage('one\n\n\n\ntwo  ', PUT_ON_BOARD_ASK)).toBe('> one\n>\n> two\n\nPut this on the board.')
  })

  it('sends the message alone when nothing is picked', () => {
    expect(quoteMessage('   ', 'hello')).toBe('hello')
  })

  it('caps a long pick', () => {
    const long = 'x'.repeat(QUOTE_MAX + 50)
    expect(cleanQuote(long)).toHaveLength(QUOTE_MAX)
    expect(cleanQuote(long).endsWith('…')).toBe(true)
  })

  it('splits a sent message back into its quote and the rest', () => {
    expect(splitQuote(quoteMessage('one\n\ntwo', 'Why?'))).toEqual({ quote: 'one\n\ntwo', rest: 'Why?' })
    expect(splitQuote('no quote here')).toEqual({ quote: '', rest: 'no quote here' })
    expect(splitQuote('>not a quote')).toEqual({ quote: '', rest: '>not a quote' })
  })
})
