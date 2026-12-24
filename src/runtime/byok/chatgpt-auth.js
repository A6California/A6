/**
 * Sign in with ChatGPT.
 *
 * The person signs in to their own ChatGPT account in the browser and lets A6
 * use their plan. Em's model requests then count against that plan's
 * allowance. No API key, and no OpenRouter key, is needed.
 *
 * This follows OpenAI's flow for apps that register on first sign-in
 * (developers.openai.com/siwc/token-sharing-open-source):
 *
 * 1. `startChatGptSignIn` builds the authorize URL. The first time, the client
 *    id is `dynamic_agent_client`; OpenAI issues A6's own id on the callback.
 * 2. The browser comes back to this runtime on 127.0.0.1 with a code.
 *    `finishChatGptSignIn` trades it for tokens (PKCE, no client secret).
 * 3. The access token lasts an hour. `chatGptSession` refreshes it; every
 *    refresh returns a new refresh token, which replaces the saved one. Two
 *    A6 processes on one vault (the Mac app and `a6 serve`) take turns by a
 *    lock file, so they never spend the same refresh token twice.
 * 4. `signOutChatGpt` forgets the tokens on this Mac and tells OpenAI to stop
 *    honouring the refresh token.
 *
 * Tokens live in OS app-data beside secrets.toml. Never in the vault, never
 * from the environment.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { appDataPaths } from '../../lib/paths.js'
import { atomicWriteJson } from '../../lib/atomic-write.js'
import { withFileLock } from '../../lib/file-lock.js'

export const CHATGPT_ISSUER = 'https://auth.openai.com'
export const CHATGPT_AUTHORIZE_URL = 'https://auth.openai.com/api/accounts/authorize'
export const CHATGPT_TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token'
/** `revocation_endpoint` in https://auth.openai.com/.well-known/openid-configuration. */
export const CHATGPT_REVOKE_URL = 'https://auth.openai.com/api/accounts/oauth/revoke'
/** What the tokens are for: OpenAI's public API, paid for by the person's plan. */
export const CHATGPT_RESOURCE = 'https://api.openai.com/v1'
export const CHATGPT_MODELS_URL = 'https://api.openai.com/v1/models'
export const CHATGPT_FIRST_CLIENT_ID = 'dynamic_agent_client'
export const CHATGPT_APP_NAME = 'A6'
/** Who the person is, a refresh token, and leave to use their plan. */
export const CHATGPT_PLAN_SCOPE = 'chatgpt.tokens.use.direct'
export const CHATGPT_SCOPES = `openid profile email offline_access resource.invoke ${CHATGPT_PLAN_SCOPE}`
export const CHATGPT_CALLBACK_PATH = '/api/muse/chatgpt/callback'

const SIGN_IN_TTL_MS = 10 * 60_000
const REFRESH_EARLY_MS = 2 * 60_000

/** Sign-ins waiting for the browser to come back, by `state`. Memory only. */
const pending = new Map()
/** One refresh at a time per store file in this process: a refresh token works once. */
const refreshing = new Map()
const MODELS_RETRY_MS = 5 * 60_000
/** Per-store-file throttle and in-flight promise for self-healing empty `models` lists. */
const modelsRefreshes = new Map()
/** Per-store-file sign-out counter so an in-flight sign-in callback never revives a signed-out session. */
const signOutEpoch = new Map()

/**
 * One writer of the tokens at a time across A6 processes. Token renewal writes
 * rotated tokens immediately inside the lock and fetches `/v1/models` outside,
 * so waiters give up after 40 s and a lock older than 60 s is taken abandoned.
 */
async function withStoreLock(vaultRoot, ctx, work) {
  const file = storePath(vaultRoot, ctx)
  await mkdir(dirname(file), { recursive: true })
  return withFileLock(`${file}.lock`, work, { waitMs: 40_000, staleMs: 60_000, ...ctx.chatGptLock })
}

function needsRefresh(store) {
  return Boolean(store.refreshToken) && (!store.accessToken || Date.now() > (store.expiresAt || 0) - REFRESH_EARLY_MS)
}

function storePath(vaultRoot, ctx = {}) {
  const env = ctx.env || process.env
  return join(dirname(appDataPaths(vaultRoot, env, ctx.platform).secrets), 'chatgpt.json')
}

async function readStore(vaultRoot, ctx) {
  const file = storePath(vaultRoot, ctx)
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

async function writeStore(vaultRoot, ctx, store) {
  const file = storePath(vaultRoot, ctx)
  // 0600 from the moment the file exists: the tokens are never readable by another account.
  await atomicWriteJson(file, store, { keepBak: false, mode: 0o600 })
  await chmod(file, 0o600).catch(() => {})
}

function base64Url(buffer) {
  return Buffer.from(buffer).toString('base64url')
}

function decodeJwtClaims(token) {
  const part = String(token || '').split('.')[1]
  if (!part) return null
  try { return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) } catch { return null }
}

/**
 * The ID token arrives straight from OpenAI's token endpoint over TLS, in
 * exchange for a code bound to this attempt by `state` and PKCE. Its claims
 * are checked here: who issued it, who it is for, that it is current, and
 * that it answers this attempt.
 */
export function checkIdToken(idToken, { clientId, nonce, now = Date.now() }) {
  const claims = decodeJwtClaims(idToken)
  if (!claims) return { error: 'OpenAI did not say who signed in.' }
  if (String(claims.iss || '').replace(/\/$/, '') !== CHATGPT_ISSUER) return { error: 'The sign-in answer did not come from OpenAI.' }
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (!audience.includes(clientId)) return { error: 'The sign-in answer was for a different app.' }
  if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= now) return { error: 'The sign-in answer had expired.' }
  if (claims.nonce !== nonce) return { error: 'The sign-in answer did not match this attempt.' }
  if (!claims.sub) return { error: 'OpenAI did not say who signed in.' }
  return { claims }
}

async function postToken(form, fetchImpl) {
  const res = await fetchImpl(CHATGPT_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(20_000),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const error = new Error(data.error_description || data.error?.message || data.error || `HTTP ${res.status}`)
    error.status = res.status
    error.code = typeof data.error === 'string' ? data.error : data.error?.code
    throw error
  }
  return data
}

function modelName(item, primary, fallback) {
  for (const key of [primary, fallback]) {
    const value = item?.[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

/**
 * Read model ids from OpenAI's `/v1/models` response.
 * Sign in with ChatGPT returns `{ models: [{ slug, display_name, visibility, ... }] }`;
 * API-key responses return `{ data: [{ id }] }`.
 */
export function parseModelsList(body) {
  if (Array.isArray(body?.models)) {
    const hasVisibility = body.models.some((item) => typeof item?.visibility === 'string')
    const items = hasVisibility ? body.models.filter((item) => item?.visibility === 'list') : body.models
    return items.map((item) => modelName(item, 'slug', 'id')).filter(Boolean).slice(0, 60)
  }
  if (Array.isArray(body?.data)) {
    return body.data.map((item) => modelName(item, 'id', 'slug')).filter(Boolean).slice(0, 60)
  }
  return []
}

/** The models this account may use, best effort. An empty list means "use the default". */
async function listModels(accessToken, fetchImpl) {
  try {
    const res = await fetchImpl(CHATGPT_MODELS_URL, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      console.warn(`[chatgpt-plan] models: GET /v1/models returned HTTP ${res.status}`)
      return []
    }
    return parseModelsList(await res.json())
  } catch (error) {
    console.warn(`[chatgpt-plan] models: GET /v1/models failed (${String(error?.name || 'error')})`)
    return []
  }
}

/**
 * Begin a sign-in. Returns the URL to open in the person's browser.
 * `origin` is this runtime's own address (http://127.0.0.1:port): the
 * browser comes back there.
 */
export async function startChatGptSignIn(vaultRoot, { origin }, ctx = {}) {
  const store = await readStore(vaultRoot, ctx)
  // One opaque id per install, made once. It is not a credential and names no person.
  if (!store.hostId) {
    store.hostId = `urn:uuid:${randomUUID()}`
    await writeStore(vaultRoot, ctx, store)
  }
  const redirectUri = `${origin}${CHATGPT_CALLBACK_PATH}`
  // The id OpenAI issued belongs to the callback address it was issued for.
  const issued = store.clientId && store.redirectUri === redirectUri ? store.clientId : ''
  const state = base64Url(randomBytes(24))
  const nonce = base64Url(randomBytes(24))
  const verifier = base64Url(randomBytes(48))
  const now = Date.now()
  for (const [key, attempt] of pending) if (now - attempt.at > SIGN_IN_TTL_MS) pending.delete(key)
  pending.set(state, {
    at: now,
    nonce,
    verifier,
    redirectUri,
    clientId: issued,
    vaultRoot,
    signOutEpoch: signOutEpoch.get(storePath(vaultRoot, ctx)) || 0,
  })

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: issued || CHATGPT_FIRST_CLIENT_ID,
    redirect_uri: redirectUri,
    scope: CHATGPT_SCOPES,
    resource: CHATGPT_RESOURCE,
    state,
    nonce,
    code_challenge: base64Url(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
    ext_agent_host_id: store.hostId,
  })
  // The app's name goes out only when A6 registers for the first time.
  if (!issued) params.set('agent_name_hint', CHATGPT_APP_NAME)
  return { url: `${CHATGPT_AUTHORIZE_URL}?${params}`, state }
}

async function persistSignIn(vaultRoot, ctx, { attempt, clientId, claims, tokens, fetchImpl }) {
  const file = storePath(vaultRoot, ctx)
  const email = typeof claims.email === 'string' ? claims.email : ''
  const models = await listModels(tokens.access_token, fetchImpl)
  const saved = await withStoreLock(vaultRoot, ctx, async () => {
    if ((signOutEpoch.get(file) || 0) !== attempt.signOutEpoch) return false
    const store = await readStore(vaultRoot, ctx)
    modelsRefreshes.delete(file)
    await writeStore(vaultRoot, ctx, {
      hostId: store.hostId,
      clientId,
      redirectUri: attempt.redirectUri,
      account: { sub: claims.sub, email, name: typeof claims.name === 'string' ? claims.name : '' },
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: Date.now() + (Number(tokens.expires_in) || 3600) * 1000,
      models,
      signedInAt: new Date().toISOString(),
    })
    return true
  })
  if (!saved) {
    await revokeRefreshToken({ refreshToken: tokens.refresh_token, clientId }, fetchImpl)
    return { ok: false, error: 'Sign-in was cancelled.' }
  }
  return { ok: true, email }
}

/**
 * The browser came back. Trade the code for tokens and save them.
 * Resolves `{ ok: true, email }` or `{ ok: false, error }` (plain words, shown to the person).
 */
export async function finishChatGptSignIn(vaultRoot, query, ctx = {}) {
  const fetchImpl = ctx.chatGptFetch || fetch
  const state = String(query.state || '')
  const attempt = pending.get(state)
  pending.delete(state)
  if (!attempt || attempt.vaultRoot !== vaultRoot || Date.now() - attempt.at > SIGN_IN_TTL_MS) {
    return { ok: false, error: 'This sign-in link is no longer waiting. Start again from Settings → Em.' }
  }
  if (query.error) {
    return { ok: false, error: query.error === 'access_denied' ? 'Sign-in was cancelled.' : `OpenAI did not finish the sign-in (${String(query.error_description || query.error).slice(0, 160)}).` }
  }
  // A first sign-in returns the id OpenAI issued for A6. Later ones may leave it out.
  const clientId = String(query.client_id || attempt.clientId || '')
  if (!query.code || !clientId || clientId === CHATGPT_FIRST_CLIENT_ID) {
    return { ok: false, error: 'OpenAI did not finish the sign-in. Try again.' }
  }

  let tokens
  try {
    tokens = await postToken({
      grant_type: 'authorization_code',
      client_id: clientId,
      code: String(query.code),
      code_verifier: attempt.verifier,
      redirect_uri: attempt.redirectUri,
      resource: CHATGPT_RESOURCE,
    }, fetchImpl)
  } catch (error) {
    return { ok: false, error: `OpenAI did not finish the sign-in (${String(error.message).slice(0, 160)}).` }
  }

  const checked = checkIdToken(tokens.id_token, { clientId, nonce: attempt.nonce })
  if (checked.error) return { ok: false, error: checked.error }
  // Signing in is not the same as sharing the plan: the person can say no to that part.
  const granted = String(tokens.scope || query.scope || '').split(/\s+/)
  if (!granted.includes(CHATGPT_PLAN_SCOPE)) {
    return { ok: false, error: 'You signed in, but did not let A6 use your ChatGPT plan. Sign in again and allow plan usage, or check that your plan includes it.' }
  }
  if (!tokens.access_token || !tokens.refresh_token) {
    return { ok: false, error: 'OpenAI did not finish the sign-in. Try again.' }
  }

  return persistSignIn(vaultRoot, ctx, { attempt, clientId, claims: checked.claims, tokens, fetchImpl })
}

function isExpiredRefreshError(error) {
  if (error?.status === 401) return true
  return (error?.status === 400 || error?.status === 403) && error?.code === 'invalid_grant'
}

async function handleMissingAccessToken(vaultRoot, ctx, store, tokens) {
  const rotated = typeof tokens?.refresh_token === 'string' && tokens.refresh_token
    && tokens.refresh_token !== store.refreshToken
  if (!rotated) return { store: { ...store, accessToken: '', problem: 'offline' }, refreshed: false }
  const saved = { ...store, accessToken: '', refreshToken: tokens.refresh_token, expiresAt: 0 }
  await writeStore(vaultRoot, ctx, saved)
  return { store: { ...saved, problem: 'offline' }, refreshed: false }
}

async function refreshTokens(vaultRoot, ctx, store) {
  const fetchImpl = ctx.chatGptFetch || fetch
  try {
    const tokens = await postToken({
      grant_type: 'refresh_token',
      client_id: store.clientId,
      refresh_token: store.refreshToken,
      resource: CHATGPT_RESOURCE,
    }, fetchImpl)
    const accessToken = typeof tokens?.access_token === 'string' ? tokens.access_token.trim() : ''
    if (!accessToken) return handleMissingAccessToken(vaultRoot, ctx, store, tokens)
    const next = {
      ...store,
      accessToken,
      // Each refresh returns a new refresh token; the old one stops working.
      refreshToken: tokens.refresh_token || store.refreshToken,
      expiresAt: Date.now() + (Number(tokens.expires_in) || 3600) * 1000,
      problem: undefined,
    }
    await writeStore(vaultRoot, ctx, next)
    return { store: next, refreshed: true }
  } catch (error) {
    // OpenAI said no for good (signed out elsewhere, 30 days unused): ask the person to sign in again.
    if (!isExpiredRefreshError(error)) return { store: { ...store, accessToken: '', problem: 'offline' }, refreshed: false }
    const next = { hostId: store.hostId, clientId: store.clientId, redirectUri: store.redirectUri, account: store.account, problem: 'expired' }
    await writeStore(vaultRoot, ctx, next)
    return { store: next, refreshed: false }
  }
}

async function mergeRefreshedModels(vaultRoot, ctx, expectedRefreshToken, models) {
  try {
    return await withStoreLock(vaultRoot, ctx, async () => {
      const latest = await readStore(vaultRoot, ctx)
      if (!latest.refreshToken || latest.refreshToken !== expectedRefreshToken) return latest
      const next = { ...latest, models }
      await writeStore(vaultRoot, ctx, next)
      return next
    })
  } catch (error) {
    console.warn(`[chatgpt-plan] models: could not save model list (${String(error?.code || error?.name || 'error')})`)
    return null
  }
}

async function refreshModelsAfterTokenRefresh(vaultRoot, ctx, store) {
  const fetchImpl = ctx.chatGptFetch || fetch
  const key = storePath(vaultRoot, ctx)
  // The renewal is hourly: ask again which models the account has, so a new one is used without signing in again.
  const models = await listModels(store.accessToken, fetchImpl)
  if (!models.length) {
    modelsRefreshes.set(key, { at: Date.now(), promise: null })
    return store
  }
  modelsRefreshes.delete(key)
  return (await mergeRefreshedModels(vaultRoot, ctx, store.refreshToken, models)) || { ...store, models }
}

function needsModelsHeal(store) {
  return Boolean(store.refreshToken && store.accessToken) && (!Array.isArray(store.models) || store.models.length === 0)
}

async function saveHealedModels(vaultRoot, ctx, models) {
  // Re-read under the lock so a concurrent sign-out or token rotation is never overwritten.
  const latest = await readStore(vaultRoot, ctx)
  if (!latest.refreshToken) return latest
  if (Array.isArray(latest.models) && latest.models.length > 0) return latest
  const next = { ...latest, models }
  try {
    await writeStore(vaultRoot, ctx, next)
  } catch (error) {
    console.warn(`[chatgpt-plan] models: could not save model list (${String(error?.name || 'error')})`)
  }
  return next
}

async function persistHealedModels(vaultRoot, ctx, accessToken) {
  const fetchImpl = ctx.chatGptFetch || fetch
  const models = await listModels(accessToken, fetchImpl)
  if (!models.length) return null
  try {
    return await withStoreLock(vaultRoot, ctx, () => saveHealedModels(vaultRoot, ctx, models))
  } catch (error) {
    console.warn(`[chatgpt-plan] models: could not save model list (${String(error?.code || error?.name || 'error')})`)
    return null
  }
}

async function healEmptyModels(vaultRoot, ctx, store) {
  if (!needsModelsHeal(store)) return store
  const key = storePath(vaultRoot, ctx)
  const now = Date.now()
  let entry = modelsRefreshes.get(key)
  if (entry?.promise) return (await entry.promise) || store
  if (entry && now - entry.at < MODELS_RETRY_MS) return store
  entry = { at: now, promise: null }
  entry.promise = persistHealedModels(vaultRoot, ctx, store.accessToken).finally(() => {
    entry.promise = null
  })
  modelsRefreshes.set(key, entry)
  return (await entry.promise) || store
}

/**
 * Renew the token while no other A6 process does. The saved sign-in is read
 * again once the lock is held: another process may have renewed it (use its
 * tokens), or the person may have signed out (do nothing).
 */
async function refreshInTurn(vaultRoot, ctx) {
  let outcome
  try {
    outcome = await withStoreLock(vaultRoot, ctx, async () => {
      const store = await readStore(vaultRoot, ctx)
      return needsRefresh(store) ? refreshTokens(vaultRoot, ctx, store) : { store, refreshed: false }
    })
  } catch (error) {
    if (error.code !== 'ELOCKED') throw error
    // The other process is still at it. Use what it saved, if anything.
    const store = await readStore(vaultRoot, ctx)
    return needsRefresh(store) ? { ...store, accessToken: '', problem: 'offline' } : store
  }
  return outcome.refreshed ? refreshModelsAfterTokenRefresh(vaultRoot, ctx, outcome.store) : outcome.store
}

/**
 * The saved sign-in, with an access token that is good right now.
 * `{ signedIn, accessToken, email, models, problem }`. `problem` is
 * `expired` when the person must sign in again, `offline` when OpenAI could
 * not be reached to renew the token.
 */
export async function chatGptSession(vaultRoot, ctx = {}) {
  let store = await readStore(vaultRoot, ctx)
  if (needsRefresh(store)) {
    const key = storePath(vaultRoot, ctx)
    if (!refreshing.has(key)) {
      refreshing.set(key, refreshInTurn(vaultRoot, ctx).finally(() => refreshing.delete(key)))
    }
    store = await refreshing.get(key)
  }
  store = await healEmptyModels(vaultRoot, ctx, store)
  return {
    signedIn: Boolean(store.refreshToken),
    accessToken: store.refreshToken ? (store.accessToken || '') : '',
    email: store.account?.email || '',
    models: Array.isArray(store.models) ? store.models : [],
    problem: store.problem || '',
  }
}

/**
 * Tell OpenAI to stop honouring a refresh token. Resolves true when OpenAI
 * confirmed. Without this a signed-out token would keep working for up to 30
 * days for anyone who had copied it.
 */
async function revokeRefreshToken({ refreshToken, clientId }, fetchImpl) {
  try {
    const res = await fetchImpl(CHATGPT_REVOKE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ token: refreshToken, token_type_hint: 'refresh_token', client_id: clientId }).toString(),
      signal: AbortSignal.timeout(8000),
    })
    if (res.ok) return true
    console.warn(`[chatgpt-plan] sign-out: OpenAI did not confirm the token was revoked (HTTP ${res.status})`)
  } catch (error) {
    console.warn(`[chatgpt-plan] sign-out: OpenAI could not be reached to revoke the token (${String(error?.name || 'error')})`)
  }
  return false
}

/** Remove the tokens from the saved sign-in and hand back what was there. */
async function forgetTokens(vaultRoot, ctx) {
  const store = await readStore(vaultRoot, ctx)
  if (Object.keys(store).length) {
    await writeStore(vaultRoot, ctx, { hostId: store.hostId, clientId: store.clientId, redirectUri: store.redirectUri })
  }
  return store
}

/**
 * Sign out: forget the tokens on this Mac, then tell OpenAI to revoke the
 * refresh token. The install id and A6's client id stay for the next sign-in.
 *
 * The tokens are forgotten first and whatever happens next, so signing out
 * works offline. Resolves `{ revoked }`: false when there was nothing to
 * revoke or OpenAI did not confirm; the person can still disconnect A6 in
 * ChatGPT Settings.
 */
export async function signOutChatGpt(vaultRoot, ctx = {}) {
  const file = storePath(vaultRoot, ctx)
  signOutEpoch.set(file, (signOutEpoch.get(file) || 0) + 1)
  modelsRefreshes.delete(file)
  // Wait for a renewal in another process, or it would save fresh tokens after this.
  const store = await withStoreLock(vaultRoot, ctx, () => forgetTokens(vaultRoot, ctx)).catch((error) => {
    if (error.code !== 'ELOCKED') throw error
    return forgetTokens(vaultRoot, ctx)
  })
  modelsRefreshes.delete(file)
  if (!store.refreshToken || !store.clientId) return { revoked: false }
  return { revoked: await revokeRefreshToken(store, ctx.chatGptFetch || fetch) }
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
}

/** The page the browser lands on after OpenAI sends it back. */
export function signInResultPage(result) {
  const title = result.ok ? 'You are signed in' : 'Sign-in did not finish'
  const line = result.ok
    ? `Em now runs on your ChatGPT plan${result.email ? ` (${escapeHtml(result.email)})` : ''}. You can close this tab and go back to A6.`
    : escapeHtml(result.error)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>A6 · ${title}</title>
<style>body{font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f5f4f0;color:#1c1c1a;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:420px;padding:32px;background:#fff;border-radius:16px;border:1px solid #e4e2dc}h1{font-size:20px;margin:0 0 8px}p{margin:0;color:#55534d}
@media (prefers-color-scheme:dark){body{background:#1a1a18;color:#eceae4}main{background:#242422;border-color:#33332f}p{color:#a9a69d}}</style>
</head><body><main><h1>${title}</h1><p>${line}</p></main></body></html>`
}
