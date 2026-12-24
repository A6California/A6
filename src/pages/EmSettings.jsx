import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { fetchEmStatus, saveEmKeys, signOutChatGpt, testEmModels } from '../services/museLocalClient.js'
import { EmKeyField, announceEmSettingsChanged, useChatGptSignIn } from '../components/EmConnect.jsx'
import { formatSettingsError } from './settingsKeys.js'
import {
  CONVERSATION_MODEL_CHOICES,
  CUSTOM_MODEL,
  DEEP_MODEL_CHOICES,
  VISION_MODEL_CHOICES,
  buildOpenAiModelChoices,
  openAiModelChoices,
  openAiModelIds,
  selectValueForModel,
} from './museModelChoices.js'
import { DEFAULT_OPENROUTER_MODEL, DEFAULT_VISION_OPENROUTER_MODEL } from '../runtime/openaiCompatible.js'
import {
  DEFAULT_REALTIME_MODEL,
  DEFAULT_REALTIME_VOICE,
  REALTIME_MODEL_CHOICES,
  REALTIME_VOICES,
} from '../../shared/voiceModels.js'
import { getSetting } from '../settings/registry.js'
import { SettingsNote, SettingsPageHeader, SettingsRow, SettingsSection, SettingsTargetContext } from '../components/settings/SettingsRow.jsx'
import { ErrorLine, SecretField, SelectControl, StatusLine, Switch, TextField } from '../components/settings/controls.jsx'
import { EmMemory } from './EmMemory.jsx'
import { EmBoardAsk } from './EmBoardAsk.jsx'

export { openAiModelChoices }

function modelLabel(model, choices) {
  const choice = choices.find((c) => c.value && c.value === model)
  return choice ? choice.label.replace(/ (—|·) .*$/, '') : model
}

function ModelRow({ id, label, testId, choices, saved, resolved, onSave }) {
  const listed = selectValueForModel(saved, choices)
  const [custom, setCustom] = useState(listed === CUSTOM_MODEL)
  useEffect(() => {
    setCustom(selectValueForModel(saved, choices) === CUSTOM_MODEL)
  }, [saved, choices])
  const value = custom ? CUSTOM_MODEL : listed
  const using = saved ? `Using ${saved}.` : `Empty uses ${resolved}.`
  return (
    <SettingsRow
      id={id}
      description={<>{`${getSetting(id).description} `}<span data-testid={`${testId}-using`}>{using}</span></>}
      below={custom && (
        <div className="settings-row__control">
          <TextField
            label={`${label}: custom model`}
            value={saved}
            placeholder="A model that is not in the list"
            testId={`${testId}-custom`}
            onSave={onSave}
          />
        </div>
      )}
    >
      <SelectControl
        label={label}
        testId={testId}
        value={value}
        options={choices}
        onChange={(next) => {
          if (next === CUSTOM_MODEL) {
            setCustom(true)
            return
          }
          setCustom(false)
          onSave(next)
        }}
      />
    </SettingsRow>
  )
}

// Settings → Em → Em runs on. Only what is set up is offered.
const PROVIDER_CHOICES = [
  { value: 'chatgpt', label: 'ChatGPT plan' },
  { value: 'openai', label: 'OpenAI key' },
  { value: 'openrouter', label: 'OpenRouter' },
  { value: 'local', label: 'Local model' },
]

/**
 * Sign in with ChatGPT. The sign-in page opens in the person's browser; this
 * row waits for the runtime to report the account, then shows who is signed in.
 */
function ChatGptRow({ status, busy, onStatus, onError, label }) {
  const account = status?.chatGpt || {}
  const { signIn, signInUrl } = useChatGptSignIn({ signedIn: Boolean(account.signedIn), onStatus, onError })

  async function signOut() {
    const next = await signOutChatGpt()
    if (next.error) onError(next.error)
    else onStatus(next)
  }

  const note = account.problem === 'expired'
    ? 'Your ChatGPT sign-in ran out. Sign in again.'
    : account.problem === 'offline'
      ? 'A6 could not reach OpenAI to renew your sign-in. Em tries again on the next message.'
      : signInUrl
        ? <>Finish signing in in your browser. If no page opened, <a href={signInUrl} target="_blank" rel="noreferrer" data-testid="em-chatgpt-link">open the sign-in page</a>.</>
        : null

  return (
    <SettingsRow id="em.chatgpt" label={label} below={note && <SettingsNote>{note}</SettingsNote>}>
      {account.signedIn ? (
        <span className="settings-secret" data-testid="em-chatgpt-signed-in">
          <span className="settings-status"><span className="settings-dot settings-dot--ok" />{account.email || 'Signed in'}</span>
          <button type="button" className="settings-btn settings-btn--quiet" disabled={busy} data-testid="em-chatgpt-sign-out" onClick={signOut}>
            Sign out
          </button>
        </span>
      ) : (
        <button type="button" className="settings-btn settings-btn--primary" disabled={busy || !status} data-testid="em-chatgpt-sign-in" onClick={signIn}>
          Sign in with ChatGPT
        </button>
      )}
    </SettingsRow>
  )
}

/** What runs where, under "Em runs on", for the two OpenAI providers. */
function providerNote(provider, status) {
  if (provider === 'openai') {
    return <SettingsNote>Everything Em does runs on your OpenAI key, images included. Nothing goes to OpenRouter.</SettingsNote>
  }
  if (provider !== 'chatgpt') return null
  return (
    <SettingsNote>
      {status?.hasOpenRouter
        ? 'Everything Em does runs on your ChatGPT plan. Images are made with your OpenRouter key, because a plan cannot make them.'
        : 'Everything Em does runs on your ChatGPT plan, except making images. Add an OpenAI or OpenRouter key for those.'}
    </SettingsNote>
  )
}

/** Choices for the Deep / high-effort row: same provider models, with an honest empty label. */
function deepModelChoices(choices) {
  return choices.map((choice) => (choice.value === '' ? { value: '', label: 'Same as conversation model' } : choice))
}

function formatProbeCheck(check) {
  const prefix = check.role === 'deep' ? 'Deep: ' : ''
  const effort = check.effort ? ` ${check.effort}` : ''
  if (check.ok) return `${prefix}${check.model}${effort} (${check.ms} ms)`
  return `${prefix}${check.model}: ${check.error || 'failed'}`
}

function probeLine(result) {
  if (!result) return null
  if (result.error && !result.checks?.length) return { tone: 'warn', text: result.error }
  const parts = (result.checks || []).map(formatProbeCheck)
  if (result.ok) return { tone: 'ok', text: `Connected · ${parts.join(' · ')}` }
  return { tone: 'warn', text: parts.join(' · ') || 'Test failed.' }
}

/** Sends a tiny live probe to confirm the active key/sign-in and chosen models respond. */
function ModelTestRow({ ready, busy, resetKey }) {
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState(null)

  useEffect(() => { setResult(null) }, [resetKey])

  async function runTest() {
    setTesting(true)
    setResult(null)
    try {
      setResult(await testEmModels())
    } finally {
      setTesting(false)
    }
  }

  const line = probeLine(result)
  return (
    <SettingsRow
      id="em.testModels"
      below={line && <StatusLine tone={line.tone} testId="em-test-result">{line.text}</StatusLine>}
    >
      <button
        type="button"
        className="settings-btn settings-btn--quiet"
        data-testid="em-test-models"
        disabled={busy || testing || !ready}
        onClick={runTest}
      >
        {testing ? 'Testing…' : 'Test'}
      </button>
    </SettingsRow>
  )
}

// One line above the Models menus, so the list itself can name models only.
const MODELS_RUN_ON = {
  chatgpt: 'ChatGPT plan',
  openai: 'OpenAI key',
  openrouter: 'OpenRouter key',
  local: 'local model',
}

function useModelChoices(status, provider) {
  const listedIds = openAiModelIds(status, provider)
  const idsKey = listedIds ? listedIds.join('\0') : ''
  const planChoices = useMemo(
    () => (provider === 'chatgpt' || provider === 'openai'
      ? buildOpenAiModelChoices(provider, idsKey ? idsKey.split('\0') : [])
      : null),
    [provider, idsKey],
  )
  const conversationChoices = planChoices || CONVERSATION_MODEL_CHOICES
  const deepChoices = useMemo(
    () => deepModelChoices(planChoices || DEEP_MODEL_CHOICES),
    [planChoices],
  )
  const visionChoices = planChoices || VISION_MODEL_CHOICES
  return { conversationChoices, deepChoices, visionChoices }
}

function ModelsSection({ status, provider, resolved, ready, busy, onSave }) {
  const { conversationChoices, deepChoices, visionChoices } = useModelChoices(status, provider)
  const resolvedDeep = status?.resolvedDeepModel || resolved
  return (
    <SettingsSection title="Models">
      {MODELS_RUN_ON[provider] && <SettingsNote>{`These models run on your ${MODELS_RUN_ON[provider]}.`}</SettingsNote>}
      <ModelRow
        id="em.conversationModel"
        label="Conversation model"
        testId="em-preferred-model"
        choices={conversationChoices}
        saved={status?.conversationModel || ''}
        resolved={resolved}
        onSave={(preferredModel) => onSave({ preferredModel })}
      />
      <ModelRow
        id="em.deepModel"
        label="Deep / high-effort model"
        testId="em-deep-model"
        choices={deepChoices}
        saved={status?.deepModel || ''}
        resolved={resolvedDeep}
        onSave={(deepModel) => onSave({ deepModel })}
      />
      <ModelRow
        id="em.visionModel"
        label="Image and vision model"
        testId="em-vision-model"
        choices={visionChoices}
        saved={status?.visionModel || ''}
        resolved={status?.resolvedVisionModel || DEFAULT_VISION_OPENROUTER_MODEL}
        onSave={(visionModel) => onSave({ visionModel })}
      />
      <ModelTestRow ready={ready} busy={busy} resetKey={`${provider}:${resolved}:${resolvedDeep}`} />
    </SettingsSection>
  )
}

function useLocalFieldFocus(localOpen) {
  const wrapRef = useRef(null)
  const shouldFocusRef = useRef(false)
  useEffect(() => {
    if (!localOpen || !shouldFocusRef.current) return
    shouldFocusRef.current = false
    wrapRef.current?.querySelector('input')?.focus({ preventScroll: true })
  }, [localOpen])
  const markFocusNextOpen = () => { shouldFocusRef.current = true }
  return { wrapRef, markFocusNextOpen }
}

/**
 * Settings → Em before Em has a model: three ways to connect, easiest first,
 * and nothing else. Models, asking first and memory wait until Em is connected.
 */
function ConnectEm({ status, busy, onSave, onStatus, onError }) {
  // A link to the local model row (Em's panel, search) opens its field right away.
  const target = useContext(SettingsTargetContext)
  const [localOpen, setLocalOpen] = useState(Boolean(status?.baseUrl) || target?.id === 'em.baseUrl')
  const { wrapRef: localWrapRef, markFocusNextOpen } = useLocalFieldFocus(localOpen)
  return (
    <>
      <SettingsSection title="Connect Em" testId="settings-em-connect">
        <ChatGptRow
          status={status}
          busy={busy}
          onStatus={onStatus}
          onError={onError}
          label={<>ChatGPT account <span className="em-connect__tag">Easiest</span></>}
        />
        <SettingsRow id="em.apiKey">
          <EmKeyField compact testId="em-api-key" onConnected={onStatus} onError={onError} />
        </SettingsRow>
        <SettingsRow
          id="em.baseUrl"
          label="Local model"
          description="Ollama or LM Studio on this Mac."
          below={localOpen && (
            <div ref={localWrapRef} className="settings-row__control">
              <TextField
                label="Local model URL"
                name="baseUrl"
                type="url"
                value={status?.baseUrl || ''}
                placeholder="http://127.0.0.1:11434/v1"
                testId="em-base-url"
                onSave={(baseUrl) => onSave({ baseUrl: baseUrl.trim() })}
              />
            </div>
          )}
        >
          {!localOpen && (
            <button
              type="button"
              className="settings-btn"
              data-testid="em-local-setup"
              onClick={() => {
                markFocusNextOpen()
                setLocalOpen(true)
              }}
            >
              Set up…
            </button>
          )}
        </SettingsRow>
      </SettingsSection>
      <SettingsNote>Model choices, asking first and memory show up here once Em is connected.</SettingsNote>
    </>
  )
}

function applySettingsError(current, message) {
  const nextError = message ? formatSettingsError(message) : ''
  if (!current) return nextError ? { muse: 'needs-key', error: nextError } : current
  if ((current.error || '') === nextError) return current
  return { ...current, error: nextError }
}

/** Settings → Em: the model key and which models Em uses. Everything saves as you change it. */
export function EmSettings() {
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    const next = await fetchEmStatus().catch((error) => ({
      muse: 'needs-key',
      error: formatSettingsError(error.message || error),
    }))
    setStatus(next)
  }, [])

  useEffect(() => { refresh() }, [refresh])

  async function save(patch) {
    setBusy(true)
    try {
      const next = await saveEmKeys(patch)
      if (next?.error) {
        // A failed save changes nothing, so the page keeps its state and shows why.
        setStatus((current) => ({ ...current, error: formatSettingsError(next.error) }))
        return false
      }
      setStatus(next)
      announceEmSettingsChanged()
      return true
    } catch (error) {
      setStatus((current) => ({ ...current, error: formatSettingsError(error.message || error) }))
      return false
    } finally {
      setBusy(false)
    }
  }

  const ready = status?.muse === 'ready'
  const resolved = status?.resolvedConversationModel || DEFAULT_OPENROUTER_MODEL
  const provider = status?.provider || (status?.hasOpenRouter ? 'openrouter' : 'local')
  const via = { chatgpt: 'on your ChatGPT plan', openai: 'on your OpenAI key', openrouter: 'through OpenRouter' }[provider] || 'on your local model'
  // The row reports a new sign-in or sign-out: show it and tell the rest of the app.
  const applyStatus = (next) => {
    setStatus(next)
    announceEmSettingsChanged()
  }
  const showError = useCallback((message) => {
    setStatus((current) => applySettingsError(current, message))
  }, [])

  return (
    <>
      <SettingsPageHeader title="Em">
        {!status && <StatusLine>Checking Em…</StatusLine>}
        {status && ready && (
          <StatusLine tone="ok" testId="settings-em-ready">
            Em is ready. Thinking with {modelLabel(resolved, CONVERSATION_MODEL_CHOICES)} {via}.
          </StatusLine>
        )}
        {status && !ready && (
          <StatusLine tone="warn" testId="settings-em-needs-key">
            Em isn’t connected yet. The board works without it.
          </StatusLine>
        )}
      </SettingsPageHeader>
      {status?.error && <ErrorLine testId="settings-save-error">{status.error}</ErrorLine>}
      {status && !ready && <ConnectEm status={status} busy={busy} onSave={save} onStatus={applyStatus} onError={showError} />}
      {ready && <ConnectedEm status={status} busy={busy} provider={provider} resolved={resolved} onSave={save} onStatus={applyStatus} onError={showError} />}
    </>
  )
}

const VOICE_OPTIONS = REALTIME_VOICES.map((id) => ({
  value: id === DEFAULT_REALTIME_VOICE ? '' : id,
  label: `${id[0].toUpperCase()}${id.slice(1)}${id === DEFAULT_REALTIME_VOICE ? ' · Recommended' : ''}`,
}))

const VOICE_MODEL_OPTIONS = [
  ...REALTIME_MODEL_CHOICES,
  { value: CUSTOM_MODEL, label: 'Custom model…' },
]

function VoiceSection({ status, busy, onSave }) {
  const voiceEnabled = status?.voiceMode === true
  const savedVoice = status?.voiceName || ''
  const voiceSelectValue = savedVoice === DEFAULT_REALTIME_VOICE ? '' : savedVoice
  if (!voiceEnabled) {
    return (
      <SettingsSection title="Voice">
        <SettingsNote>
          Live voice with Em (⇧⌘E) is off. Turn on Voice mode in Settings → Beta features to choose a voice and model.
        </SettingsNote>
      </SettingsSection>
    )
  }
  return (
    <SettingsSection title="Voice">
      <SettingsNote>
        {status?.hasOpenAi
          ? 'Live voice runs on your OpenAI API key (~$0.02–$0.03/min on Mini, ~$0.06–$0.08/min on Flagship). Press ⇧⌘E anywhere in A6.'
          : 'Live voice (⇧⌘E anywhere in A6) needs an OpenAI API key saved above.'}
      </SettingsNote>
      <SettingsRow id="em.voiceName">
        <SelectControl
          label="Voice"
          testId="em-voice-name"
          value={voiceSelectValue}
          disabled={busy || !status}
          options={VOICE_OPTIONS}
          onChange={(voiceName) => onSave({ voiceName })}
        />
      </SettingsRow>
      <ModelRow
        id="em.voiceModel"
        label="Realtime voice model"
        testId="em-voice-model"
        choices={VOICE_MODEL_OPTIONS}
        saved={status?.voiceModel || ''}
        resolved={DEFAULT_REALTIME_MODEL}
        onSave={(voiceModel) => onSave({ voiceModel })}
      />
      <SettingsRow id="em.voiceSummary">
        <Switch
          label="Call-end summary"
          checked={status?.voiceSummary !== false}
          disabled={busy || !status}
          testId="em-voice-summary"
          onChange={(voiceSummary) => onSave({ voiceSummary })}
        />
      </SettingsRow>
    </SettingsSection>
  )
}

/** Settings → Em once connected: every way Em can run, and the rest of Em's settings. */
function ConnectedEm({ status, busy, provider, resolved, onSave: save, onStatus: applyStatus, onError: showError }) {
  const ready = true
  return (
    <>
      <SettingsSection title="Model key">
        <SettingsRow
          id="em.provider"
          below={providerNote(provider, status)}
        >
          <SelectControl
            label="Em runs on"
            testId="em-provider"
            value={status?.providerChoice || ''}
            disabled={busy || !status}
            options={[
              { value: '', label: 'Automatic' },
              ...PROVIDER_CHOICES.filter((choice) => status?.providers?.[choice.value] || status?.providerChoice === choice.value),
            ]}
            onChange={(next) => save({ provider: next })}
          />
        </SettingsRow>
        <ChatGptRow status={status} busy={busy} onStatus={applyStatus} onError={showError} />
        <SettingsRow id="em.openaiKey">
          <SecretField
            label="OpenAI key"
            name="openai"
            saved={Boolean(status?.hasOpenAi)}
            busy={busy}
            placeholder="sk-…"
            testId="em-openai-key"
            formTestId="settings-openai-key"
            saveTestId="settings-openai-key-save"
            onSave={(openai) => save({ openai })}
            removeTestId="settings-openai-key-remove"
            onRemove={() => save({ openai: '' })}
          />
        </SettingsRow>
        <SettingsRow id="em.openrouterKey">
          <SecretField
            label="OpenRouter key"
            name="openrouter"
            saved={Boolean(status?.hasOpenRouter)}
            busy={busy}
            placeholder="sk-or-…"
            testId="em-openrouter-key"
            formTestId="settings-keys"
            saveTestId="settings-keys-save"
            onSave={(openrouter) => save({ openrouter })}
            removeTestId="settings-keys-remove"
            onRemove={() => save({ openrouter: '' })}
          />
        </SettingsRow>
        <SettingsRow id="em.baseUrl">
          <TextField
            label="Local model URL"
            name="baseUrl"
            type="url"
            value={status?.baseUrl || ''}
            placeholder="http://127.0.0.1:11434/v1"
            testId="em-base-url"
            onSave={(baseUrl) => save({ baseUrl: baseUrl.trim() })}
          />
        </SettingsRow>
      </SettingsSection>

      <EmBoardAsk />

      <ModelsSection
        status={status}
        provider={provider}
        resolved={resolved}
        ready={ready}
        busy={busy}
        onSave={save}
      />
      <VoiceSection status={status} busy={busy} onSave={save} />
      <EmMemory />
      <SettingsNote>The board works without a model. Changes save as you make them.</SettingsNote>
    </>
  )
}
