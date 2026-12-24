import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchEmStatus, saveEmKeys, startChatGptSignIn } from '../services/museLocalClient.js'
import { formatSettingsError, secretFromForm } from '../pages/settingsKeys.js'
import './em-connect.css'

// How long A6 keeps checking for the browser to come back from OpenAI.
const SIGN_IN_WAIT_MS = 10 * 60_000
const SIGN_IN_POLL_MS = 2000

/** Tell the rest of the app (Em's panel, Settings, the Desk) that Em's setup changed. */
export function announceEmSettingsChanged() {
  window.dispatchEvent(new Event('a6:em-settings-changed'))
}

/**
 * Sign in with ChatGPT. The sign-in page opens in the person's browser; this
 * waits for the runtime to report the account, then hands the new status on.
 */
export function useChatGptSignIn({ signedIn, onStatus, onError }) {
  const [signInUrl, setSignInUrl] = useState('')
  const [starting, setStarting] = useState(false)
  const timer = useRef(null)
  const startingRef = useRef(false)
  const cancelledRef = useRef(false)
  const inFlightRef = useRef(false)
  const stop = useCallback(() => {
    clearInterval(timer.current)
    timer.current = null
    inFlightRef.current = false
  }, [])
  useEffect(() => {
    cancelledRef.current = false
    return () => {
      cancelledRef.current = true
      stop()
    }
  }, [stop])
  useEffect(() => {
    if (!signedIn) return
    stop()
    setSignInUrl('')
  }, [signedIn, stop])

  const startPoll = useCallback((until) => {
    stop()
    timer.current = setInterval(async () => {
      if (cancelledRef.current || inFlightRef.current) return
      if (Date.now() > until) {
        stop()
        setSignInUrl('')
        return
      }
      inFlightRef.current = true
      try {
        const next = await fetchEmStatus().catch(() => null)
        if (cancelledRef.current || !timer.current) return
        if (next?.chatGpt?.signedIn) {
          stop()
          setSignInUrl('')
          onStatus(next)
        }
      } finally {
        inFlightRef.current = false
      }
    }, SIGN_IN_POLL_MS)
  }, [onStatus, stop])

  const signIn = useCallback(async () => {
    if (startingRef.current) return
    startingRef.current = true
    setStarting(true)
    onError?.(null)
    let started
    try {
      started = await startChatGptSignIn()
    } catch (error) {
      started = { error: error?.message || 'Could not start ChatGPT sign-in.' }
    } finally {
      startingRef.current = false
      if (!cancelledRef.current) setStarting(false)
    }
    if (cancelledRef.current) return
    if (started?.error || !started?.url) {
      stop()
      setSignInUrl('')
      onError?.(started?.error || 'Could not start ChatGPT sign-in.')
      return
    }
    setSignInUrl(started.url)
    window.open(started.url, '_blank', 'noopener')
    startPoll(Date.now() + SIGN_IN_WAIT_MS)
  }, [onError, startPoll, stop])

  return { signIn, signInUrl, starting }
}

/**
 * Which provider a pasted key belongs to. OpenRouter keys start `sk-or-`,
 * OpenAI keys `sk-`. Anything else is not a key Em can use.
 */
export function keyProvider(key) {
  const value = String(key || '').trim()
  if (/^sk-or-/i.test(value)) return 'openrouter'
  if (/^sk-/i.test(value)) return 'openai'
  return null
}

/** Save one pasted key under the provider it belongs to. Resolves to the new status, or `{ error }`. */
export async function connectWithKey(key) {
  const provider = keyProvider(key)
  if (!provider) return { error: 'That doesn’t look like an OpenAI or OpenRouter key. Those start with sk-.' }
  const next = await saveEmKeys({ [provider]: key.trim() })
  if (next?.error) return { error: formatSettingsError(next.error) }
  announceEmSettingsChanged()
  return next
}

/**
 * One field for an OpenAI or OpenRouter key: A6 tells which from the key.
 * `className` lets Settings and Em's panel size it their own way.
 */
export function EmKeyField({ onConnected, onError, testId = 'em-connect-key', compact = false }) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const inputRef = useRef(null)
  const hadError = useRef(false)
  return (
    <form
      className={`em-connect__key${compact ? ' em-connect__key--compact' : ''}`}
      data-testid={`${testId}-form`}
      onSubmit={async (event) => {
        event.preventDefault()
        if (busy) return
        const value = secretFromForm(event.currentTarget, 'em-key', draft)
        if (!value) {
          inputRef.current?.focus()
          return
        }
        setBusy(true)
        const next = await connectWithKey(value)
        setBusy(false)
        if (next.error) {
          hadError.current = true
          onError?.(next.error)
          return
        }
        hadError.current = false
        setDraft('')
        if (inputRef.current) inputRef.current.value = ''
        onConnected?.(next)
      }}
    >
      <input
        ref={inputRef}
        className="em-connect__input"
        aria-label="OpenAI or OpenRouter key"
        name="em-key"
        type="password"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        data-1p-ignore="true"
        data-lpignore="true"
        placeholder={compact ? 'Paste a key' : 'sk-…'}
        value={draft}
        data-testid={testId}
        onChange={(event) => {
          setDraft(event.target.value)
          if (hadError.current) {
            hadError.current = false
            onError?.(null)
          }
        }}
      />
      <button type="submit" className="em-connect__btn" disabled={busy} data-testid={`${testId}-save`}>
        {busy ? 'Connecting…' : 'Connect'}
      </button>
    </form>
  )
}

/**
 * Em's panel before Em has a model: Em says hello and the person connects
 * right here. ChatGPT first (no key), then a pasted key, then a model on this Mac.
 */
export function EmConnectPanel({ status, greet, onStatus, onOpenLocal }) {
  const [errorState, setErrorState] = useState(null)
  const setSourceError = useCallback((source, message) => {
    setErrorState((prev) => {
      if (!message) return prev?.source === source ? null : prev
      return { source, message: formatSettingsError(message) }
    })
  }, [])
  const showChatGptError = useCallback((message) => setSourceError('chatgpt', message), [setSourceError])
  const showKeyError = useCallback((message) => setSourceError('key', message), [setSourceError])
  const applyStatus = useCallback((next) => {
    onStatus?.(next)
    announceEmSettingsChanged()
  }, [onStatus])
  const { signIn, signInUrl, starting } = useChatGptSignIn({
    signedIn: Boolean(status?.chatGpt?.signedIn),
    onStatus: applyStatus,
    onError: showChatGptError,
  })
  const error = errorState?.message || null
  return (
    <section className="em-connect" data-testid="em-needs-key" aria-label="Connect Em">
      {greet ? (
        <>
          <p className="em-connect__say">Hi, I’m Em. I think with you on the board: sorting ideas, drafting, finding what connects.</p>
          <p className="em-connect__say em-connect__say--quiet">To start, connect me to a model.</p>
        </>
      ) : (
        <p className="em-connect__say em-connect__say--quiet">Connect me to a model to keep going.</p>
      )}
      <button type="button" className="em-connect__btn em-connect__btn--primary em-connect__btn--wide" disabled={!status || starting} data-testid="em-connect-chatgpt" onClick={signIn}>
        {starting ? 'Opening ChatGPT…' : 'Sign in with ChatGPT'}
      </button>
      <p className="em-connect__meta em-connect__meta--center">
        {signInUrl
          ? <>Finish signing in in your browser. If no page opened, <a href={signInUrl} target="_blank" rel="noreferrer">open the sign-in page</a>.</>
          : 'Uses your ChatGPT plan. No key needed.'}
      </p>
      <div className="em-connect__or" role="separator">or paste a key</div>
      <EmKeyField onConnected={onStatus} onError={showKeyError} />
      {error
        ? <p className="em-connect__meta em-connect__meta--error" role="alert" data-testid="em-connect-error">{error}</p>
        : <p className="em-connect__meta">OpenAI or OpenRouter. It stays on this Mac.</p>}
      <button type="button" className="em-connect__link" data-testid="em-connect-local" onClick={onOpenLocal}>
        Use a model on this Mac
      </button>
      <p className="em-connect__meta em-connect__foot">The board works without me.</p>
    </section>
  )
}

const VIA = { chatgpt: 'your ChatGPT plan', openai: 'your OpenAI key', openrouter: 'your OpenRouter key', local: 'the model on this Mac' }

/** Em's first words once connected in the panel: two ways in, and nothing to dismiss. */
export function EmConnectedHello({ provider, onWalkthrough, onOwn, onAddKey }) {
  return (
    <section className="em-connect" data-testid="em-connected-hello" aria-label="Em is connected">
      <p className="em-connect__say">Connected. I’m running on {VIA[provider] || 'your model'}.</p>
      <p className="em-connect__say em-connect__say--quiet">Want me to walk you through this board, or start on something of your own?</p>
      <div className="em-connect__choices">
        <button type="button" className="em-connect__btn" data-testid="em-hello-walkthrough" onClick={onWalkthrough}>Walk me through this board</button>
        <button type="button" className="em-connect__btn" data-testid="em-hello-own" onClick={onOwn}>I have something in mind</button>
      </div>
      {provider === 'chatgpt' && (
        <p className="em-connect__meta em-connect__foot">A ChatGPT plan can’t make images. <button type="button" className="em-connect__inline" onClick={onAddKey}>Add a key</button> for that.</p>
      )}
    </section>
  )
}

/**
 * Em's panel slot for connecting: the connect card while Em has no model, and
 * Em's hello right after the person connects here, until they pick a way in
 * or the thread has messages.
 */
export function EmConnectSlot({ status, needsKey, ready, messageCount, onStatus, onOpenSettings, onWalkthrough, onFocusComposer }) {
  const [hello, setHello] = useState(false)
  const wasNeeding = useRef(needsKey)
  useEffect(() => {
    if (wasNeeding.current && ready) setHello(true)
    wasNeeding.current = needsKey
  }, [needsKey, ready])

  if (needsKey) {
    return <EmConnectPanel status={status} greet={messageCount === 0} onStatus={onStatus} onOpenLocal={() => onOpenSettings('em.baseUrl')} />
  }
  if (!hello || messageCount > 0) return null
  return (
    <EmConnectedHello
      provider={status?.provider}
      onWalkthrough={() => { setHello(false); onWalkthrough() }}
      onOwn={() => { setHello(false); onFocusComposer() }}
      onAddKey={() => onOpenSettings('em')}
    />
  )
}
