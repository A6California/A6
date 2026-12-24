// Sign-in to A6 Beta for the nightly backup.
//
// A6 registers itself with Beta's OAuth server as an app on this machine
// (loopback redirect), the person signs in and clicks Allow in the browser,
// and Beta hands back a short access token plus a refresh token. Tokens live
// in app-data next to the model keys, never in the vault.

import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { vaultAppData } from '../lib/paths.js'

export const DEFAULT_BETA_ORIGIN = 'https://a-6.org'
export const SYNC_SCOPES = 'boards:read boards:sync offline_access'
const AUTH_FILE = 'cloud-auth.json'
const PENDING_TTL_MS = 15 * 60 * 1000
const REFRESH_EARLY_MS = 60 * 1000

export function betaOrigin(env = process.env) {
  return String(env.A6_BETA_ORIGIN || DEFAULT_BETA_ORIGIN).replace(/\/+$/, '')
}

export function cloudAuthPath(vaultRoot, env = process.env, platform = process.platform) {
  return join(vaultAppData(vaultRoot, env, platform), AUTH_FILE)
}

export async function readCloudAuth(vaultRoot, ctx = {}) {
  const file = cloudAuthPath(vaultRoot, ctx.env, ctx.platform)
  if (!existsSync(file)) return {}
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

async function writeCloudAuth(vaultRoot, data, ctx = {}) {
  const file = cloudAuthPath(vaultRoot, ctx.env, ctx.platform)
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
  await rename(tmp, file)
}

export function isConnected(auth) {
  return Boolean(auth?.refreshToken && auth?.clientId)
}

function base64url(buf) {
  return Buffer.from(buf).toString('base64url')
}

async function postJson(fetchImpl, url, body) {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const reason = data.error_description || data.error || `HTTP ${res.status}`
    throw new Error(`A6 Beta said no: ${reason}`)
  }
  return data
}

/**
 * The sign-in page Beta advertises. Beta sends people to log in on that host,
 * so the authorize page must live there too or the login cookie never reaches
 * it and the browser loops between the two.
 */
async function authorizeEndpoint(fetchImpl, origin) {
  try {
    const res = await fetchImpl(`${origin}/.well-known/oauth-authorization-server`, { headers: { accept: 'application/json' } })
    if (res.ok) {
      const meta = await res.json()
      const url = new URL(meta.authorization_endpoint)
      const home = new URL(origin)
      // Only Beta's own host or one of its subdomains (mcp.a-6.org for a-6.org), over the same scheme.
      const sameSite = url.hostname === home.hostname || url.hostname.endsWith(`.${home.hostname}`)
      if (sameSite && url.protocol === home.protocol) return url
    }
  } catch {
    // Older Beta or offline: fall back to the configured origin.
  }
  return new URL(`${origin}/api/mcp/oauth/authorize`)
}

/**
 * Step 1: register (once per redirect) and return the URL to open in the browser.
 * @param {{ redirectUri: string, fetchImpl?: typeof fetch }} opts
 */
export async function startConnect(vaultRoot, { redirectUri, fetchImpl = globalThis.fetch }, ctx = {}) {
  const origin = betaOrigin(ctx.env)
  const auth = await readCloudAuth(vaultRoot, ctx)
  let clientId = auth.origin === origin && auth.redirectUri === redirectUri ? auth.clientId : null
  if (!clientId) {
    const client = await postJson(fetchImpl, `${origin}/api/mcp/oauth/register`, {
      client_name: 'A6 on this Mac',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      software_id: 'a6-local',
    })
    clientId = client.client_id
  }
  const verifier = base64url(randomBytes(32))
  const state = base64url(randomBytes(16))
  const challenge = base64url(createHash('sha256').update(verifier).digest())
  await writeCloudAuth(vaultRoot, {
    ...auth,
    origin,
    clientId,
    redirectUri,
    pending: { state, verifier, expiresAt: Date.now() + PENDING_TTL_MS },
  }, ctx)
  const url = await authorizeEndpoint(fetchImpl, origin)
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: SYNC_SCOPES,
    state,
  }).toString()
  return { authorizeUrl: url.toString() }
}

/** Step 2: the browser comes back with ?code&state; trade the code for tokens. */
export async function finishConnect(vaultRoot, { code, state, fetchImpl = globalThis.fetch }, ctx = {}) {
  const auth = await readCloudAuth(vaultRoot, ctx)
  const pending = auth.pending
  if (!pending || pending.state !== state || Date.now() > pending.expiresAt) {
    throw new Error('This sign-in link expired. Press Connect again.')
  }
  const tokens = await postJson(fetchImpl, `${auth.origin}/api/mcp/oauth/token`, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: auth.redirectUri,
    client_id: auth.clientId,
    code_verifier: pending.verifier,
  })
  if (!String(tokens.scope || '').split(/\s+/).includes('boards:sync')) {
    throw new Error('A6 Beta did not allow backups for this connection.')
  }
  const { pending: _drop, ...rest } = auth
  await writeCloudAuth(vaultRoot, {
    ...rest,
    accessToken: tokens.access_token,
    accessExpiresAt: Date.now() + Number(tokens.expires_in || 3600) * 1000,
    refreshToken: tokens.refresh_token || null,
    scope: tokens.scope,
    connectedAt: new Date().toISOString(),
  }, ctx)
  return { connected: Boolean(tokens.refresh_token) }
}

/** A valid access token, refreshed when it is about to expire. Refresh tokens rotate. */
export async function getAccessToken(vaultRoot, { fetchImpl = globalThis.fetch } = {}, ctx = {}) {
  const auth = await readCloudAuth(vaultRoot, ctx)
  if (!isConnected(auth)) throw new Error('Not connected to A6 Beta')
  if (auth.accessToken && Date.now() < auth.accessExpiresAt - REFRESH_EARLY_MS) return auth.accessToken
  const tokens = await postJson(fetchImpl, `${auth.origin}/api/mcp/oauth/token`, {
    grant_type: 'refresh_token',
    refresh_token: auth.refreshToken,
    client_id: auth.clientId,
  })
  await writeCloudAuth(vaultRoot, {
    ...auth,
    accessToken: tokens.access_token,
    accessExpiresAt: Date.now() + Number(tokens.expires_in || 3600) * 1000,
    refreshToken: tokens.refresh_token || auth.refreshToken,
  }, ctx)
  return tokens.access_token
}

export async function disconnect(vaultRoot, ctx = {}) {
  await rm(cloudAuthPath(vaultRoot, ctx.env, ctx.platform), { force: true })
}
