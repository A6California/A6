import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ChatMessageBody } from '../src/components/chatMessageBody.jsx'

const typed = 'Remember:\n- call Maya\n1. bring the notes\n• leave by four'

function html(role, text, docked = true) {
  return renderToStaticMarkup(createElement(ChatMessageBody, { docked, role, text }))
}

describe('docked chat keeps what the person typed', () => {
  it('keeps line breaks and list markers in the user message', () => {
    const markup = html('user', typed)
    expect(markup).toContain('chat-message-text--plain')
    expect(markup).toContain(typed)
    expect(markup).not.toContain('<li')
    expect(markup).not.toContain('<p>')
  })

  it('still renders Em lists as markdown', () => {
    const markup = html('assistant', '- one\n- two')
    expect(markup).toContain('<li')
    expect(markup).toContain('one')
    expect(markup).toContain('two')
  })

  it('leaves the floating panel as raw text for the user', () => {
    const markup = html('user', typed, false)
    expect(markup).toContain(typed)
    expect(markup).not.toContain('<li')
  })

  it('renders Em replies as markdown in the floating panel too', () => {
    const markup = html('assistant', '**Bold** and:\n- one\n- two', false)
    expect(markup).toContain('chat-markdown')
    expect(markup).toContain('<strong>Bold</strong>')
    expect(markup).toContain('<li')
    expect(markup).toContain('one')
    expect(markup).toContain('two')
  })
})
