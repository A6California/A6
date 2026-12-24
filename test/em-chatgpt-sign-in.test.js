import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { initVault } from '../src/commands/init.js'
import { loadModelKeys } from '../src/runtime/keys.js'
import { appDataPaths } from '../src/lib/paths.js'
import { CHATGPT_MODELS_URL, CHATGPT_REVOKE_URL, CHATGPT_TOKEN_URL, chatGptSession, parseModelsList, signOutChatGpt } from '../src/runtime/byok/chatgpt-auth.js'
import { startServer } from '../src/runtime/serve.js'
import { resolveDecisionTarget } from '../src/runtime/openaiCompatible.js'
import { CUSTOM_MODEL, openAiModelChoices } from '../src/pages/museModelChoices.js'
import { rmTempRoot, tempCtx } from './helpers.js'

/**
 * A person signs in with ChatGPT from Settings → Em. Em then runs on their
 * plan: the reply and the turn decision go to OpenAI with the sign-in's
 * token, and nothing is sent to OpenRouter. OpenAI is a stand-in here.
 */

const jwt = (claims) => `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`

/** A stand-in for OpenAI's token and model endpoints. */
function fakeOpenAi({
  scope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
  refreshStatus = 200,
  revokeStatus = 200,
  modelsHandler,
} = {}) {
  const calls = []
  let nonce = ''
  let refreshes = 0
  const chatGptFetch = async (url, init = {}) => {
    const form = init.body ? Object.fromEntries(new URLSearchParams(init.body)) : null
    calls.push({ url: String(url), form, auth: init.headers?.authorization })
    if (String(url) === CHATGPT_MODELS_URL) {
      if (modelsHandler) return modelsHandler(url, init)
      return new Response(JSON.stringify({ data: [{ id: 'gpt-plan-big' }, { id: 'gpt-plan-mini' }] }), { status: 200 })
    }
    if (String(url) === CHATGPT_REVOKE_URL) {
      if (!revokeStatus) throw new TypeError('fetch failed')
      return new Response('{}', { status: revokeStatus })
    }
    if (String(url) !== CHATGPT_TOKEN_URL) return new Response('{}', { status: 404 })
    if (form.grant_type === 'refresh_token') {
      if (refreshStatus !== 200) return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: refreshStatus })
      refreshes += 1
      return new Response(JSON.stringify({ access_token: `at-${refreshes + 1}`, refresh_token: `rt-${refreshes + 1}`, expires_in: 3600 }), { status: 200 })
    }
    return new Response(JSON.stringify({
      access_token: 'at-1',
      refresh_token: 'rt-1',
      expires_in: 3600,
      scope,
      id_token: jwt({ iss: 'https://auth.openai.com', aud: 'oaiapp_a6test', sub: 'user-1', email: 'person@example.com', nonce, exp: Math.floor(Date.now() / 1000) + 600 }),
    }), { status: 200 })
  }
  return { calls, chatGptFetch, setNonce: (value) => { nonce = value } }
}

async function signIn(base, openai, { clientId = 'oaiapp_a6test' } = {}) {
  const { url } = await fetch(`${base}/api/muse/chatgpt/sign-in`, { method: 'POST' }).then((res) => res.json())
  const authorize = new URL(url)
  openai.setNonce(authorize.searchParams.get('nonce'))
  const back = new URL(authorize.searchParams.get('redirect_uri'))
  back.searchParams.set('code', 'code-1')
  back.searchParams.set('state', authorize.searchParams.get('state'))
  if (clientId) back.searchParams.set('client_id', clientId)
  const page = await fetch(back)
  return { authorize, page, html: await page.text() }
}

describe('Sign in with ChatGPT', () => {
  const clean = []
  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  async function boot(openai, extra = {}) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const ctx = { ...t.ctx, chatGptFetch: openai.chatGptFetch }
    const started = await startServer(t.vault, { ...ctx, skipVite: true, port: 0, ...extra })
    clean.push(() => started.close())
    return { t, ctx, started, base: `http://127.0.0.1:${started.port}` }
  }

  it('registers A6 on first sign-in, saves the tokens in app-data, and signs out', async () => {
    const openai = fakeOpenAi()
    const { t, ctx, base, started } = await boot(openai)

    const first = await signIn(base, openai)
    // The request OpenAI's sign-in page gets.
    const asked = Object.fromEntries(first.authorize.searchParams)
    expect(`${first.authorize.origin}${first.authorize.pathname}`).toBe('https://auth.openai.com/api/accounts/authorize')
    expect(asked).toMatchObject({
      response_type: 'code',
      client_id: 'dynamic_agent_client',
      agent_name_hint: 'A6',
      redirect_uri: `http://127.0.0.1:${started.port}/api/muse/chatgpt/callback`,
      scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
      resource: 'https://api.openai.com/v1',
      code_challenge_method: 'S256',
    })
    expect(asked.ext_agent_host_id).toMatch(/^urn:uuid:[0-9a-f-]{36}$/)
    expect(asked.code_challenge.length).toBeGreaterThan(40)

    expect(first.page.status).toBe(200)
    expect(first.html).toContain('You are signed in')
    // The code was traded with the id OpenAI issued, the PKCE verifier, and no secret.
    const exchange = openai.calls.find((call) => call.form?.grant_type === 'authorization_code').form
    expect(exchange).toMatchObject({ client_id: 'oaiapp_a6test', code: 'code-1', redirect_uri: asked.redirect_uri, resource: 'https://api.openai.com/v1' })
    expect(exchange.code_verifier.length).toBeGreaterThan(40)
    expect(exchange).not.toHaveProperty('client_secret')

    const status = await fetch(`${base}/api/muse/status`).then((res) => res.json())
    expect(status).toMatchObject({ muse: 'ready', provider: 'chatgpt', chatGpt: { signedIn: true, email: 'person@example.com' }, resolvedConversationModel: 'gpt-plan-big' })
    expect(JSON.stringify(status)).not.toMatch(/at-1|rt-1/)

    // Tokens are in OS app-data, not in the vault.
    const store = join(dirname(appDataPaths(t.vault, t.env, 'linux').secrets), 'chatgpt.json')
    expect(JSON.parse(await readFile(store, 'utf8'))).toMatchObject({ clientId: 'oaiapp_a6test', refreshToken: 'rt-1' })
    const vaultFiles = await readdir(t.vault, { recursive: true })
    expect(vaultFiles.some((name) => /chatgpt/i.test(name))).toBe(false)

    // A second sign-in reuses A6's issued id and does not register again.
    const again = await signIn(base, openai, { clientId: '' })
    expect(again.authorize.searchParams.get('client_id')).toBe('oaiapp_a6test')
    expect(again.authorize.searchParams.has('agent_name_hint')).toBe(false)
    expect(again.authorize.searchParams.get('ext_agent_host_id')).toBe(asked.ext_agent_host_id)
    expect(again.html).toContain('You are signed in')

    const out = await fetch(`${base}/api/muse/chatgpt/sign-out`, { method: 'POST' }).then((res) => res.json())
    expect(out).toMatchObject({ provider: '', chatGpt: { signedIn: false } })
    expect((await loadModelKeys(t.vault, ctx)).chatgpt.accessToken).toBe('')
    expect(existsSync(store)).toBe(true)
    expect(await readFile(store, 'utf8')).not.toMatch(/rt-1|at-1/)
  })

  it('lets the person pick what Em runs on when more than one is set up', async () => {
    const openai = fakeOpenAi()
    const { t, ctx, base } = await boot(openai)
    const save = (patch) => fetch(`${base}/api/muse/keys`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch),
    }).then((res) => res.json())
    await signIn(base, openai)

    // Automatic: the ChatGPT plan comes first, and the helper jobs follow it.
    const both = await save({ openrouter: 'sk-or-test-not-real' })
    expect(both).toMatchObject({ provider: 'chatgpt', providerChoice: '', providers: { chatgpt: true, openrouter: true, local: false }, hasOpenRouter: true })
    const onPlan = await loadModelKeys(t.vault, ctx)
    expect(onPlan.openrouter).toBe('')
    expect(onPlan.helper).toMatch(/^a6-chatgpt-plan\./)
    // The plan has no fast decision model; the saved key gives it Jev.
    expect(resolveDecisionTarget(onPlan)).toEqual({ kind: 'openrouter', apiKey: 'sk-or-test-not-real' })

    // Picked OpenRouter: the sign-in stays, but nothing runs on the plan.
    const picked = await save({ provider: 'openrouter' })
    expect(picked).toMatchObject({ provider: 'openrouter', providerChoice: 'openrouter', chatGpt: { signedIn: true }, resolvedConversationModel: 'openai/gpt-6-luna' })
    const onOpenRouter = await loadModelKeys(t.vault, ctx)
    expect(onOpenRouter).toMatchObject({ openrouter: 'sk-or-test-not-real', helper: 'sk-or-test-not-real' })
    expect(onOpenRouter.chatgpt.accessToken).toBe('')

    // Removing the picked key falls back to what is left, and the pick is kept for when it returns.
    const removed = await save({ openrouter: '' })
    expect(removed).toMatchObject({ provider: 'chatgpt', providerChoice: 'openrouter', hasOpenRouter: false, providers: { openrouter: false } })
    expect(await save({ provider: 'nonsense' })).toMatchObject({ providerChoice: '', provider: 'chatgpt' })
  })

  it('turns away a callback it did not start, and a sign-in without plan usage', async () => {
    const openai = fakeOpenAi({ scope: 'openid profile email' })
    const { base } = await boot(openai)

    const stray = await fetch(`${base}/api/muse/chatgpt/callback?code=x&state=not-mine&client_id=oaiapp_x`)
    expect(stray.status).toBe(400)
    expect(await stray.text()).toContain('no longer waiting')
    expect(openai.calls).toEqual([])

    const identityOnly = await signIn(base, openai)
    expect(identityOnly.page.status).toBe(400)
    expect(identityOnly.html).toContain('did not let A6 use your ChatGPT plan')
    expect((await fetch(`${base}/api/muse/status`).then((res) => res.json())).chatGpt.signedIn).toBe(false)

    // The same link cannot be used twice.
    const replay = await fetch(identityOnly.page.url)
    expect(replay.status).toBe(400)
  })

  it('renews the hourly token, keeps the new refresh token, and asks again when OpenAI says no', async () => {
    const openai = fakeOpenAi()
    const { t, ctx, base } = await boot(openai)
    await signIn(base, openai)

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61 * 60_000 })
    // Two readers at once share one refresh: a refresh token works once.
    const [a, b] = await Promise.all([loadModelKeys(t.vault, ctx), loadModelKeys(t.vault, ctx)])
    expect(a.chatgpt.accessToken).toBe('at-2')
    expect(b.chatgpt.accessToken).toBe('at-2')
    const refreshes = openai.calls.filter((call) => call.form?.grant_type === 'refresh_token')
    expect(refreshes).toHaveLength(1)
    expect(refreshes[0].form).toMatchObject({ client_id: 'oaiapp_a6test', refresh_token: 'rt-1', resource: 'https://api.openai.com/v1' })
    expect(refreshes[0].form).not.toHaveProperty('scope')

    vi.setSystemTime(Date.now() + 61 * 60_000)
    expect((await loadModelKeys(t.vault, ctx)).chatgpt.accessToken).toBe('at-3')
    expect(openai.calls.filter((call) => call.form?.grant_type === 'refresh_token').at(-1).form.refresh_token).toBe('rt-2')

    // OpenAI refuses the refresh: the person is asked to sign in again.
    const refusing = fakeOpenAi({ refreshStatus: 400 })
    vi.setSystemTime(Date.now() + 61 * 60_000)
    const ended = await loadModelKeys(t.vault, { ...ctx, chatGptFetch: refusing.chatGptFetch })
    expect(ended.chatgpt).toMatchObject({ signedIn: false, accessToken: '', problem: 'expired', email: 'person@example.com' })
  })

  it('tells OpenAI to revoke the refresh token on sign-out, and still signs out when it cannot', async () => {
    const openai = fakeOpenAi()
    const { t, ctx, base } = await boot(openai)
    const store = join(dirname(appDataPaths(t.vault, t.env, 'linux').secrets), 'chatgpt.json')
    await signIn(base, openai)

    await fetch(`${base}/api/muse/chatgpt/sign-out`, { method: 'POST' })
    const revokes = openai.calls.filter((call) => call.url === CHATGPT_REVOKE_URL)
    expect(revokes).toHaveLength(1)
    expect(revokes[0].form).toEqual({ token: 'rt-1', token_type_hint: 'refresh_token', client_id: 'oaiapp_a6test' })
    expect(await readFile(store, 'utf8')).not.toMatch(/rt-1|at-1/)

    // Signed out already: there is nothing to revoke, and OpenAI is not asked again.
    expect(await signOutChatGpt(t.vault, ctx)).toEqual({ revoked: false })
    expect(openai.calls.filter((call) => call.url === CHATGPT_REVOKE_URL)).toHaveLength(1)

    // Offline, or OpenAI says no: the tokens are still gone from this Mac.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const revokeStatus of [0, 503]) {
      const failing = fakeOpenAi({ revokeStatus })
      await signIn(base, openai)
      expect(await signOutChatGpt(t.vault, { ...ctx, chatGptFetch: failing.chatGptFetch })).toEqual({ revoked: false })
      expect(await readFile(store, 'utf8')).not.toMatch(/rt-1|at-1/)
      expect((await fetch(`${base}/api/muse/status`).then((res) => res.json())).chatGpt.signedIn).toBe(false)
    }
    // The log names the failure and never the token.
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/rt-1|at-1/)
    warn.mockRestore()
  })

  it('does not spend a refresh token another A6 process is already renewing', async () => {
    const openai = fakeOpenAi()
    const { t, ctx, base } = await boot(openai)
    const store = join(dirname(appDataPaths(t.vault, t.env, 'linux').secrets), 'chatgpt.json')
    await signIn(base, openai)
    const saved = JSON.parse(await readFile(store, 'utf8'))
    const refreshCalls = () => openai.calls.filter((call) => call.form?.grant_type === 'refresh_token')

    // The hour is up, and another process holds the lock while it renews.
    await writeFile(store, JSON.stringify({ ...saved, expiresAt: Date.now() - 1000 }))
    await writeFile(`${store}.lock`, 'other-process')
    const waiting = chatGptSession(t.vault, ctx)
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(refreshCalls()).toHaveLength(0)
    // It finishes: new tokens saved, lock released.
    await writeFile(store, JSON.stringify({ ...saved, accessToken: 'at-other', refreshToken: 'rt-other', expiresAt: Date.now() + 3600_000 }))
    await rm(`${store}.lock`)
    expect(await waiting).toMatchObject({ signedIn: true, accessToken: 'at-other', problem: '' })
    expect(refreshCalls()).toHaveLength(0)
    expect(JSON.parse(await readFile(store, 'utf8')).refreshToken).toBe('rt-other')

    // The other process never finishes in time: Em waits for the next turn and the token is not spent.
    await writeFile(store, JSON.stringify({ ...saved, expiresAt: Date.now() - 1000 }))
    await writeFile(`${store}.lock`, 'other-process')
    expect(await chatGptSession(t.vault, { ...ctx, chatGptLock: { waitMs: 100 } })).toMatchObject({ signedIn: true, accessToken: '', problem: 'offline' })
    expect(refreshCalls()).toHaveLength(0)

    // A lock left by a process that died is cleared, and the renewal goes ahead.
    const longAgo = new Date(Date.now() - 5 * 60_000)
    await utimes(`${store}.lock`, longAgo, longAgo)
    expect(await chatGptSession(t.vault, ctx)).toMatchObject({ signedIn: true, accessToken: 'at-2' })
    expect(refreshCalls()).toHaveLength(1)
    expect(refreshCalls()[0].form.refresh_token).toBe('rt-1')
    expect(existsSync(`${store}.lock`)).toBe(false)
  })

  it('answers a turn on the plan and asks the small GPT for the turn decision', async () => {
    const openai = fakeOpenAi()
    const outside = []
    const realFetch = globalThis.fetch
    const planReply = (text) => new Response(
      `${[{ type: 'response.output_text.delta', delta: text }, { type: 'response.completed', response: { usage: { input_tokens: 20, output_tokens: 4, total_tokens: 24 } } }]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')}`,
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    )
    const decisions = []
    const { base } = await boot(openai, {
      jevFetch: async (url, init) => {
        decisions.push({ url: String(url), auth: init.headers.authorization ?? init.headers.Authorization, body: JSON.parse(init.body) })
        // The plan cannot reach OpenAI's decision model here, so the small GPT is asked.
        if (String(url).endsWith('/v1/decisions')) {
          return new Response(JSON.stringify({ error: { code: 'subscription_sharing_route_not_supported' } }), { status: 403 })
        }
        return planReply(JSON.stringify({ answers: { effort: { choice: 'fast', confidence: 0.9 }, board: { choice: 'none', confidence: 0.9 } } }))
      },
    })
    await signIn(base, openai)

    vi.stubGlobal('fetch', async (url, init) => {
      const host = new URL(String(url)).host
      if (host.startsWith('127.0.0.1')) return realFetch(url, init)
      outside.push({ url: String(url), host, auth: init?.headers?.authorization, body: init?.body ? JSON.parse(init.body) : null })
      if (host === 'api.openai.com') return planReply('Hello from your plan.')
      return new Response('{}', { status: 500 })
    })

    const res = await realFetch(`${base}/api/muse/v2`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userMessage: 'hello there', surfaceId: 'home', canvasContext: { shapes: [], selectedIds: [] } }),
    })
    const events = (await res.text()).split('\n')
      .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
      .map((line) => JSON.parse(line.slice(6)))

    expect(events.filter((event) => event.type === 'content').map((event) => event.content).join('')).toContain('Hello from your plan.')
    expect(events.some((event) => event.type === 'error')).toBe(false)

    const chat = outside.filter((call) => call.host === 'api.openai.com')
    expect(chat.length).toBeGreaterThan(0)
    expect(chat[0].url).toBe('https://api.openai.com/v1/responses')
    expect(chat[0].auth).toBe('Bearer at-1')
    expect(chat[0].body).toMatchObject({ model: 'gpt-plan-big', store: false, stream: true })
    expect(typeof chat[0].body.instructions).toBe('string')
    // Nothing needs OpenRouter.
    expect(outside.filter((call) => call.host.includes('openrouter'))).toEqual([])

    expect(decisions.map((call) => call.url)).toEqual(['https://api.openai.com/v1/decisions', 'https://api.openai.com/v1/responses'])
    expect(decisions[0]).toMatchObject({ auth: 'Bearer at-1', body: { model: 'gpt-6-luna' } })
    expect(decisions[1].auth).toBe('Bearer at-1')
    expect(decisions[1].body).toMatchObject({ model: 'gpt-plan-mini', store: false, stream: true, text: { format: { type: 'json_object' } } })
  }, 20_000)

  it('parses OpenAI SIWC models with visibility filtering and legacy data fallback', async () => {
    const openai = fakeOpenAi({
      modelsHandler: () => new Response(JSON.stringify({
        models: [
          { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list' },
          { slug: 'gpt-6.1-terra', display_name: 'GPT-6.1 Terra', visibility: 'list' },
          { slug: 'hidden-model', display_name: 'Hidden', visibility: 'hide' },
          { slug: 'gpt-6-nano', display_name: 'GPT-6 Nano', visibility: 'list' },
        ],
      }), { status: 200 }),
    })
    const { t, ctx, base } = await boot(openai)
    await signIn(base, openai)

    const status = await fetch(`${base}/api/muse/status`).then((res) => res.json())
    expect(status.chatGpt.models).toEqual(['gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-nano'])
    expect(status.resolvedConversationModel).toBe('gpt-6.1-terra')
    expect(resolveDecisionTarget(await loadModelKeys(t.vault, ctx))).toMatchObject({ kind: 'chatgpt', model: 'gpt-6-nano' })

    // Unit coverage for parseModelsList edge cases.
    expect(parseModelsList({ models: [{ slug: 'gpt-a' }, { id: 'gpt-b' }] })).toEqual(['gpt-a', 'gpt-b'])
    expect(parseModelsList({ models: [{ slug: 'gpt-shown', visibility: 'list' }, { slug: 'gpt-hidden', visibility: 'hide' }, { id: 'gpt-also', visibility: 'list' }] })).toEqual(['gpt-shown', 'gpt-also'])
    expect(parseModelsList({ data: [{ id: ' gpt-1 ' }, { slug: 'gpt-2' }, { id: '  ' }, null] })).toEqual(['gpt-1', 'gpt-2'])
    expect(parseModelsList({ models: Array.from({ length: 70 }, (_, i) => ({ slug: `gpt-${i}`, visibility: 'list' })) })).toHaveLength(60)
    expect(parseModelsList(null)).toEqual([])
    expect(parseModelsList({})).toEqual([])
  })

  it('self-heals an existing session with empty models without refreshing the token', async () => {
    const openai = fakeOpenAi({
      modelsHandler: () => new Response(JSON.stringify({
        models: [
          { slug: 'gpt-6.1-terra', visibility: 'list' },
          { slug: 'gpt-6-nano', visibility: 'list' },
          { slug: 'internal-only', visibility: 'hide' },
        ],
      }), { status: 200 }),
    })
    const { t, base } = await boot(openai)
    const storeFile = join(dirname(appDataPaths(t.vault, t.env, t.ctx.platform).secrets), 'chatgpt.json')
    await mkdir(dirname(storeFile), { recursive: true })
    await writeFile(storeFile, JSON.stringify({
      clientId: 'oaiapp_a6test',
      account: { sub: 'user-1', email: 'person@example.com' },
      accessToken: 'at-existing',
      refreshToken: 'rt-existing',
      expiresAt: Date.now() + 3_600_000,
      models: [],
    }))

    const status = await fetch(`${base}/api/muse/status`).then((res) => res.json())
    expect(status.chatGpt.models).toEqual(['gpt-6.1-terra', 'gpt-6-nano'])
    expect(status.resolvedConversationModel).toBe('gpt-6.1-terra')
    expect(openai.calls.filter((call) => call.url === CHATGPT_TOKEN_URL)).toHaveLength(0)
    expect(openai.calls.filter((call) => call.url === CHATGPT_MODELS_URL)).toEqual([
      { url: CHATGPT_MODELS_URL, form: null, auth: 'Bearer at-existing' },
    ])
    expect(JSON.parse(await readFile(storeFile, 'utf8'))).toMatchObject({
      accessToken: 'at-existing',
      refreshToken: 'rt-existing',
      models: ['gpt-6.1-terra', 'gpt-6-nano'],
    })

    // Once saved, later status calls read the cached list without hitting OpenAI again.
    await fetch(`${base}/api/muse/status`).then((res) => res.json())
    expect(openai.calls.filter((call) => call.url === CHATGPT_MODELS_URL)).toHaveLength(1)
  })

  it('deduplicates concurrent heals, throttles failures, and never logs tokens', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let mode = 'error'
    let resolveHold
    const hold = new Promise((resolve) => { resolveHold = resolve })
    let onFirstCall
    const firstCall = new Promise((resolve) => { onFirstCall = resolve })
    let modelCalls = 0
    const openai = fakeOpenAi({
      modelsHandler: async () => {
        modelCalls += 1
        if (modelCalls === 1) {
          onFirstCall()
          await hold
        }
        if (mode === 'error') return new Response('server error', { status: 500 })
        if (mode === 'empty') return new Response(JSON.stringify({ models: [] }), { status: 200 })
        return new Response(JSON.stringify({ models: [{ slug: 'gpt-6.1-terra', visibility: 'list' }] }), { status: 200 })
      },
    })
    const { t, base } = await boot(openai)
    const storeFile = join(dirname(appDataPaths(t.vault, t.env, t.ctx.platform).secrets), 'chatgpt.json')
    await mkdir(dirname(storeFile), { recursive: true })
    await writeFile(storeFile, JSON.stringify({
      clientId: 'oaiapp_a6test',
      account: { sub: 'user-1', email: 'person@example.com' },
      accessToken: 'secret-token-never-log',
      refreshToken: 'rt-1',
      expiresAt: Date.now() + 3_600_000,
      models: [],
    }))

    const pendingA = fetch(`${base}/api/muse/status`).then((res) => res.json())
    const pendingB = fetch(`${base}/api/muse/status`).then((res) => res.json())
    await firstCall
    await new Promise((resolve) => setTimeout(resolve, 25))
    resolveHold()
    const [resA, resB] = await Promise.all([pendingA, pendingB])
    expect(resA.chatGpt.models).toEqual([])
    expect(resB.chatGpt.models).toEqual([])
    expect(modelCalls).toBe(1)

    // Repeated calls within 5 minutes stay throttled.
    await fetch(`${base}/api/muse/status`).then((res) => res.json())
    expect(modelCalls).toBe(1)
    const warnings = warn.mock.calls.flat().join('\n')
    expect(warnings).toContain('HTTP 500')
    expect(warnings).not.toContain('secret-token-never-log')
    expect(warnings).not.toContain('Bearer')

    // After 5 minutes, an empty response retries once and throttles again.
    mode = 'empty'
    vi.setSystemTime(Date.now() + 5 * 60_000)
    await fetch(`${base}/api/muse/status`).then((res) => res.json())
    await fetch(`${base}/api/muse/status`).then((res) => res.json())
    expect(modelCalls).toBe(2)

    // After another 5 minutes, a populated response heals the stored list.
    mode = 'ok'
    vi.setSystemTime(Date.now() + 5 * 60_000)
    const healed = await fetch(`${base}/api/muse/status`).then((res) => res.json())
    expect(healed.chatGpt.models).toEqual(['gpt-6.1-terra'])
    expect(modelCalls).toBe(3)
  })

  it('never offers Gemini or Claude in openAiModelChoices when ChatGPT models are empty', () => {
    const choices = openAiModelChoices({ chatGpt: { signedIn: true, models: [] } }, 'chatgpt')
    expect(choices).not.toBeNull()
    expect(choices[0]).toEqual({ value: '', label: 'Default for my ChatGPT plan' })
    expect(choices.at(-1)).toEqual({ value: CUSTOM_MODEL, label: 'Custom model…' })
    expect(choices.map((c) => c.value)).toEqual(['', 'gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', CUSTOM_MODEL])
    for (const choice of choices) {
      expect(choice.value).not.toMatch(/gemini|claude|google\/|anthropic\//i)
      expect(choice.label).not.toMatch(/gemini|claude/i)
    }
  })

  it('locks healed model writes against rotated tokens, ignores concurrent sign-out, and clears throttle on sign-out', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let mode = 'ok'
    let onModelsCalled
    let modelsCalled = new Promise((resolve) => { onModelsCalled = resolve })
    let resolveHold
    let hold = Promise.resolve()
    let modelCalls = 0
    const openai = fakeOpenAi({
      modelsHandler: async () => {
        modelCalls += 1
        onModelsCalled()
        await hold
        if (mode === 'error') return new Response('server error', { status: 500 })
        return new Response(JSON.stringify({ models: [{ slug: 'gpt-6.1-terra', visibility: 'list' }] }), { status: 200 })
      },
    })
    const { t, ctx } = await boot(openai)
    const storeFile = join(dirname(appDataPaths(t.vault, t.env, t.ctx.platform).secrets), 'chatgpt.json')
    await mkdir(dirname(storeFile), { recursive: true })

    // 1. Concurrent token rotation holds the file lock while self-heal finishes /v1/models.
    const initial = {
      hostId: 'urn:uuid:host-1',
      clientId: 'oaiapp_a6test',
      redirectUri: 'http://127.0.0.1:7340/api/muse/chatgpt/callback',
      account: { sub: 'user-1', email: 'person@example.com' },
      accessToken: 'at-old',
      refreshToken: 'rt-old',
      expiresAt: Date.now() + 3_600_000,
      models: [],
    }
    await writeFile(storeFile, JSON.stringify(initial))
    await writeFile(`${storeFile}.lock`, 'other-process')

    const healing = chatGptSession(t.vault, ctx)
    await modelsCalled
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(JSON.parse(await readFile(storeFile, 'utf8')).models).toEqual([])

    await writeFile(storeFile, JSON.stringify({ ...initial, accessToken: 'at-rotated', refreshToken: 'rt-rotated' }))
    await rm(`${storeFile}.lock`)
    const healed = await healing
    expect(healed).toMatchObject({ signedIn: true, accessToken: 'at-rotated', models: ['gpt-6.1-terra'] })
    expect(JSON.parse(await readFile(storeFile, 'utf8'))).toMatchObject({
      accessToken: 'at-rotated',
      refreshToken: 'rt-rotated',
      models: ['gpt-6.1-terra'],
    })
    expect(existsSync(`${storeFile}.lock`)).toBe(false)

    // 2. Sign-out clears any failure throttle AND prevents an in-flight heal from reviving tokens.
    await signOutChatGpt(t.vault, ctx)
    mode = 'error'
    await writeFile(storeFile, JSON.stringify(initial))
    modelsCalled = new Promise((resolve) => { onModelsCalled = resolve })
    const failed = await chatGptSession(t.vault, ctx)
    expect(failed.models).toEqual([])
    expect(modelCalls).toBe(2)
    // Still throttled before sign-out.
    await chatGptSession(t.vault, ctx)
    expect(modelCalls).toBe(2)

    await signOutChatGpt(t.vault, ctx)
    await writeFile(storeFile, JSON.stringify(initial))
    mode = 'ok'
    hold = new Promise((resolve) => { resolveHold = resolve })
    modelsCalled = new Promise((resolve) => { onModelsCalled = resolve })

    const inFlightHeal = chatGptSession(t.vault, ctx)
    await modelsCalled
    expect(modelCalls).toBe(3)
    await signOutChatGpt(t.vault, ctx)
    resolveHold()

    const afterSignOut = await inFlightHeal
    expect(afterSignOut).toMatchObject({ signedIn: false, accessToken: '', models: [] })
    const stored = JSON.parse(await readFile(storeFile, 'utf8'))
    expect(stored).toEqual({
      hostId: 'urn:uuid:host-1',
      clientId: 'oaiapp_a6test',
      redirectUri: 'http://127.0.0.1:7340/api/muse/chatgpt/callback',
    })
    expect(existsSync(`${storeFile}.lock`)).toBe(false)
    warn.mockRestore()
  })
})
