import { memo } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { splitQuote } from '../services/emQuote.js'

const REMARK_PLUGINS = [remarkGfm]
const VAULT_ASSET_RE = /^\/a6-asset\/[a-f0-9]{64}(\.[a-z0-9]{1,5})?$/

const MARKDOWN_COMPONENTS = {
  a: ({ href, children: linkChildren }) => (
    <a className="chat-markdown__link" href={href} target="_blank" rel="noreferrer">
      {linkChildren}
    </a>
  ),
  // A picture from another site would be fetched the moment the reply shows, and its
  // address can carry board text out. Vault pictures show; any other becomes a link to click.
  img: ({ src, alt }) => (VAULT_ASSET_RE.test(src || '')
    ? <img src={src} alt={alt || ''} />
    : <a className="chat-markdown__link" href={src} target="_blank" rel="noreferrer">{alt || 'picture'}</a>),
}

function EmMarkdown({ children }) {
  const text = String(children || '')
  if (!text) return null
  return (
    <div className="chat-markdown">
      <Markdown
        remarkPlugins={REMARK_PLUGINS}
        components={MARKDOWN_COMPONENTS}
      >
        {text}
      </Markdown>
    </div>
  )
}

/**
 * Shows Em's replies as markdown in both docked and floating panels.
 * The person's own message is returned as typed, so a line break or a
 * list marker stays on the line they pressed.
 */
export const ChatMessageBody = memo(function ChatMessageBody({ role, text }) {
  const body = String(text || '')
  if (!body) return null
  if (role === 'user') {
    const { quote, rest } = splitQuote(body)
    if (!quote) return <span className="chat-message-text chat-message-text--plain">{body}</span>
    return (
      <>
        <span className="chat-message-quote" data-testid="em-message-quote">{quote}</span>
        {rest && <span className="chat-message-text chat-message-text--plain">{rest}</span>}
      </>
    )
  }
  return <EmMarkdown>{body}</EmMarkdown>
})
