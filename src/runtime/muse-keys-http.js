import { BadBaseUrlError, loadModelKeys, publicKeyStatus, saveModelKeys } from './keys.js'
import { capturePagesEnabled, setCapturePagesEnabled } from './capture-pages.js'
import { dreamingEnabled, editionsEnabledForVault, setExperimentalSettings, voiceModeEnabled } from './experimental-settings.js'
import { readBetaTester, setBetaTester } from './beta-tester.js'
import { readJsonBody } from './request.js'
import { CHATGPT_CALLBACK_PATH, finishChatGptSignIn, signInResultPage, signOutChatGpt, startChatGptSignIn } from './byok/chatgpt-auth.js'
import { probeModelKeys } from './byok/model-probe.js'

async function status(vaultRoot, ctx, keys) {
  const [capturePages, dreaming, editions, voiceMode, betaTester] = await Promise.all([
    capturePagesEnabled(vaultRoot, ctx),
    dreamingEnabled(vaultRoot, ctx),
    editionsEnabledForVault(vaultRoot, ctx),
    voiceModeEnabled(vaultRoot, ctx),
    betaTesterStatus(vaultRoot, ctx),
  ])
  return {
    ...publicKeyStatus(keys, ctx?.env || process.env),
    capturePages,
    dreaming,
    editions,
    voiceMode,
    ...betaTester,
  }
}

/** Beta tester mode for Settings: on or off, and how the last turn went. */
async function betaTesterStatus(vaultRoot, ctx) {
  const state = await readBetaTester(vaultRoot, ctx)
  return {
    betaTester: state.enabled,
    betaTesterSince: state.since,
    lastTrace: state.enabled ? state.lastTrace : null,
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

/** Saves the keys and answers with the new status, or answers 400 for a model address that is not a plain web address. */
async function saveKeysAndAnswer(res, vaultRoot, patch, ctx) {
  let keys
  try {
    keys = await saveModelKeys(vaultRoot, patch, ctx)
  } catch (error) {
    if (!(error instanceof BadBaseUrlError)) throw error
    sendJson(res, 400, { error: error.message })
    return
  }
  sendJson(res, 200, await status(vaultRoot, ctx, keys))
}

/** The key and model fields a Settings save sent, under the names saveModelKeys reads. */
function keysPatch(body) {
  const fields = {
    openrouter: body.openrouter ?? body.openRouterApiKey,
    openai: body.openai,
    baseUrl: body.baseUrl,
    preferredModel: body.preferredModel ?? body.model,
    deepModel: body.deepModel ?? body.deep_model,
    visionModel: body.visionModel ?? body.vision_model,
    voiceModel: body.voiceModel ?? body.voice_model,
    voiceName: body.voiceName ?? body.voice_name,
  }
  const patch = Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null))
  if (typeof body.voiceSummary === 'boolean') patch.voiceSummary = body.voiceSummary
  if (typeof body.provider === 'string') patch.provider = body.provider
  return patch
}

async function routeChatGptAuth(req, res, url, path, vaultRoot, ctx) {
  // Sign in with ChatGPT: Settings asks for the URL, the browser comes back to the callback.
  if (req.method === 'POST' && path === '/api/muse/chatgpt/sign-in') {
    const origin = `http://127.0.0.1:${req.socket.localPort}`
    const { url: signInUrl } = await startChatGptSignIn(vaultRoot, { origin }, ctx)
    sendJson(res, 200, { url: signInUrl })
    return true
  }
  if (req.method === 'GET' && path === CHATGPT_CALLBACK_PATH) {
    const result = await finishChatGptSignIn(vaultRoot, Object.fromEntries(url.searchParams), ctx)
    res.writeHead(result.ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(signInResultPage(result))
    return true
  }
  if (req.method === 'POST' && path === '/api/muse/chatgpt/sign-out') {
    await signOutChatGpt(vaultRoot, ctx)
    const keys = await loadModelKeys(vaultRoot, ctx)
    sendJson(res, 200, await status(vaultRoot, ctx, keys))
    return true
  }
  return false
}

async function applyFeatureToggles(vaultRoot, body, ctx) {
  if (typeof body.capturePages === 'boolean') {
    await setCapturePagesEnabled(vaultRoot, body.capturePages, ctx)
  }
  if (typeof body.dreaming === 'boolean' || typeof body.editions === 'boolean' || typeof body.voiceMode === 'boolean') {
    await setExperimentalSettings(vaultRoot, body, ctx)
  }
  if (typeof body.betaTester === 'boolean') {
    await setBetaTester(vaultRoot, body.betaTester, ctx)
  }
}

export async function handleEmKeyRoutes(req, res, vaultRoot, ctx) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname

  if (req.method === 'GET' && (path === '/api/muse/status' || path === '/api/muse/key-status')) {
    const keys = await loadModelKeys(vaultRoot, ctx)
    sendJson(res, 200, await status(vaultRoot, ctx, keys))
    return true
  }

  if (req.method === 'POST' && path === '/api/muse/test') {
    const keys = await loadModelKeys(vaultRoot, ctx)
    const result = await probeModelKeys(keys, { env: ctx?.env || process.env, fetchImpl: ctx?.probeFetch || fetch })
    sendJson(res, 200, result)
    return true
  }

  if (await routeChatGptAuth(req, res, url, path, vaultRoot, ctx)) return true

  if (req.method === 'POST' && path === '/api/muse/keys') {
    const body = await readJsonBody(req)
    const patch = keysPatch(body)
    await applyFeatureToggles(vaultRoot, body, ctx)
    await saveKeysAndAnswer(res, vaultRoot, patch, ctx)
    return true
  }

  return false
}
