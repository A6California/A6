import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { appDataPaths } from '../lib/paths.js'
import { parseToml, stringifyToml } from '../lib/toml.js'
import { writeSecretFile } from '../lib/secret-file.js'
import { resolveConversationModel, resolveDecisionTarget, resolveDeepModel, resolveVisionModel } from './openaiCompatible.js'
import { helperKeyFor } from './byok/chatgpt-gateway.js'
import { chatGptSession } from './byok/chatgpt-auth.js'
import { freshOpenAiKeyModels, listOpenAiKeyModels, openAiKeySession } from './byok/openai-key.js'

/** What Em can run on, in the order used when the person has not picked. */
export const EM_PROVIDERS = ['chatgpt', 'openai', 'openrouter', 'local']

async function readSecretsFile(secrets) {
  if (!existsSync(secrets)) return {}
  try { return parseToml(await readFile(secrets, 'utf8')) } catch { return {} }
}

function savedOpenAiModels(file) {
  return String(file.openai_models || '').split(',').filter(Boolean)
}

function attachVoiceMetadata(keys, file) {
  keys.voiceModel = file.voice_model || ''
  keys.voiceName = file.voice_name || ''
  keys.voiceSummary = file.voice_summary !== 'false'
  keys.openaiSavedModels = keys.chatgpt?.via === 'api-key' && Array.isArray(keys.chatgpt.models)
    ? keys.chatgpt.models
    : savedOpenAiModels(file)
}

function readSavedFlags(keys) {
  return {
    chatgpt: Boolean(keys.chatgpt?.accessToken),
    openai: Boolean(keys.openai),
    openrouter: Boolean(keys.openrouter),
    local: Boolean(keys.baseUrl),
  }
}

function resolvePublicSaved(keys) {
  return keys.saved || {
    chatgpt: Boolean(keys.chatgpt?.accessToken),
    openai: Boolean(keys.hasOpenAiKey),
    openrouter: Boolean(keys.openrouter),
    local: Boolean(keys.baseUrl),
  }
}

function resolveOpenAiModelsList(keys) {
  return keys.chatgpt?.via === 'api-key' && Array.isArray(keys.chatgpt.models) ? keys.chatgpt.models : []
}

export async function loadModelKeys(vaultRoot, ctx = {}) {
  const env = ctx.env || process.env
  const secrets = appDataPaths(vaultRoot, env, ctx.platform).secrets
  const file = await readSecretsFile(secrets)
  const keys = {
    // Signed in with ChatGPT (Settings → Em): Em runs on the person's plan. Never from the environment.
    chatgpt: await chatGptSession(vaultRoot, ctx),
    // The person's own OpenAI API key, saved in Settings. Never from the environment.
    openai: file.openai_api_key || '',
    openrouter: env.A6_OPENROUTER_API_KEY || env.OPENROUTER_API_KEY || file.openrouter_api_key || '',
    baseUrl: env.A6_BASE_URL || file.base_url || '',
    preferredModel: file.preferred_model || env.A6_MODEL || '',
    deepModel: file.deep_model || '',
    visionModel: file.vision_model || env.A6_DESCRIBE_IMAGE_MODEL || env.VISION_MODEL || '',
    // Developers only, from the environment: send beta tester traces to a LangSmith
    // project of your own instead of A6 (src/runtime/em-trace.js). Never saved, never in Settings.
    langsmith: env.A6_LANGSMITH_API_KEY || '',
    traceProject: env.A6_LANGSMITH_PROJECT || '',
    traceEndpoint: env.A6_LANGSMITH_ENDPOINT || '',
  }
  // Everything saved, before the person's choice narrows it (Settings shows these).
  const saved = readSavedFlags(keys)
  const savedOpenRouter = keys.openrouter
  const savedOpenAi = keys.openai
  // Settings → Em → "Em runs on". Empty means automatic: ChatGPT, then an OpenAI key, then OpenRouter, then local.
  const choice = EM_PROVIDERS.includes(file.provider) ? file.provider : ''
  const provider = saved[choice] ? choice : (EM_PROVIDERS.find((id) => saved[id]) || '')
  await narrowToProvider(keys, provider, file, ctx)
  keys.saved = saved
  // The OpenRouter key as saved, for the few things a ChatGPT plan cannot do (images, the decision model).
  // An OpenAI key can do both, so on that provider nothing goes to OpenRouter.
  keys.openrouterSaved = provider === 'openai' ? '' : savedOpenRouter
  // The OpenAI key as saved, kept inside the runtime so Realtime voice works even when text chat runs on another provider.
  keys.openaiSaved = savedOpenAi
  attachVoiceMetadata(keys, file)
  keys.provider = provider
  keys.providerChoice = choice
  // What Em's helper jobs (nod line, answer check, research, image reads) send as their key.
  // On OpenRouter it is the OpenRouter key. On a ChatGPT plan or an OpenAI key it is a stand-in
  // that runs them on OpenAI (byok/chatgpt-gateway.js). On a local model they stay off.
  keys.helper = keys.openrouter || (provider === 'chatgpt' || provider === 'openai'
    ? helperKeyFor(secrets, () => helperSignIn(vaultRoot, ctx, env))
    : '')
  return keys
}

/**
 * The rest of the runtime reads one provider: hide what was not picked. An
 * OpenAI key runs on the same OpenAI road as a ChatGPT sign-in (byok/openai-key.js).
 */
async function narrowToProvider(keys, provider, file, ctx) {
  keys.hasOpenAiKey = Boolean(keys.openai)
  // Keep the real ChatGPT sign-in for Settings before an OpenAI key takes the shared OpenAI road.
  keys.chatGptAccount = keys.chatgpt
  if (provider === 'openai') {
    // The list saved with the key, asked again at start and every six hours (freshOpenAiKeyModels).
    const saved = String(file.openai_models || '').split(',').filter(Boolean)
    keys.chatgpt = openAiKeySession(keys.openai, await freshOpenAiKeyModels(keys.openai, saved, ctx.openAiFetch || fetch))
  }
  else if (provider !== 'chatgpt') keys.chatgpt = { ...keys.chatgpt, accessToken: '' }
  keys.openai = ''
  if (provider !== 'openrouter') keys.openrouter = ''
  if (provider !== 'local') keys.baseUrl = ''
}

/** What the helper road needs right now: the token, the models, and who makes images. */
async function helperSignIn(vaultRoot, ctx, env) {
  const now = await loadModelKeys(vaultRoot, ctx)
  return {
    accessToken: now.chatgpt.accessToken,
    models: now.chatgpt.models,
    mainModel: resolveConversationModel(now, env),
    smallModel: resolveDecisionTarget({ ...now, openrouterSaved: '' }).model || '',
    openRouterKey: now.openrouterSaved,
    // An OpenAI key makes images itself; a plan cannot.
    ...(now.chatgpt.via === 'api-key' ? { imagesKey: now.chatgpt.accessToken } : {}),
  }
}

export function emStatus(keys) {
  if (keys.chatgpt?.accessToken || keys.openrouter || keys.baseUrl) return 'ready'
  return 'needs-key'
}

/** What Em runs on: the person's pick, else a ChatGPT sign-in, then OpenRouter, then a local URL. */
export function emProvider(keys) {
  if (typeof keys.provider === 'string') return keys.provider
  if (keys.chatgpt?.accessToken) return keys.chatgpt.via === 'api-key' ? 'openai' : 'chatgpt'
  if (keys.openrouter) return 'openrouter'
  if (keys.baseUrl) return 'local'
  return ''
}

function publicChatGptStatus(keys) {
  const account = keys.chatGptAccount || keys.chatgpt
  const models = !keys.chatGptAccount && keys.chatgpt?.via === 'api-key'
    ? []
    : (Array.isArray(account?.models) ? account.models : [])
  return {
    signedIn: Boolean(account?.signedIn),
    email: account?.email || '',
    problem: account?.problem || '',
    // Model names the account may use, for the Models lists in Settings.
    models,
  }
}

function hasVoiceCredential(keys) {
  if (keys.saved) return Boolean(keys.saved.openai || keys.saved.chatgpt)
  return Boolean(keys.hasOpenAiKey || keys.chatgpt?.accessToken)
}

export function publicKeyStatus(keys, env = process.env) {
  const providers = resolvePublicSaved(keys)
  return {
    muse: emStatus(keys),
    provider: emProvider(keys),
    // The person's pick ('' is automatic) and what is set up to pick from.
    providerChoice: keys.providerChoice || '',
    providers,
    // Who is signed in with ChatGPT. Tokens never leave the runtime.
    // The OpenAI key itself never leaves the runtime; Settings learns only that one is saved, and its models.
    hasOpenAi: providers.openai,
    hasVoiceKey: hasVoiceCredential(keys),
    openAiModels: resolveOpenAiModelsList(keys),
    chatGpt: publicChatGptStatus(keys),
    hasOpenRouter: providers.openrouter,
    hasBaseUrl: providers.local,
    baseUrl: keys.baseUrl || '',
    conversationModel: keys.preferredModel || '',
    deepModel: keys.deepModel || '',
    visionModel: keys.visionModel || '',
    voiceModel: keys.voiceModel || '',
    voiceName: keys.voiceName || '',
    voiceSummary: keys.voiceSummary !== false,
    resolvedConversationModel: resolveConversationModel(keys, env),
    resolvedDeepModel: resolveDeepModel(keys, env),
    resolvedVisionModel: resolveVisionModel(keys, env),
  }
}

/** A value typed into Settings, as one line with no control characters. */
function oneLine(value) {
  // eslint-disable-next-line no-control-regex
  return String(value).replace(/[\u0000-\u001f\u007f]+/g, '').trim()
}

export class BadBaseUrlError extends Error {
  constructor(message) {
    super(message)
    this.name = 'BadBaseUrlError'
  }
}

/**
 * The address of a model server the person runs (Ollama, LM Studio). Every
 * Em turn is sent there, board text included, so it has to be a plain http(s)
 * address: no other scheme, and no sign-in written into it. Empty clears it.
 */
export function cleanBaseUrl(value) {
  const text = oneLine(value)
  if (!text) return ''
  let url
  try {
    url = new URL(text)
  } catch {
    throw new BadBaseUrlError('The model address must be a full URL, such as http://127.0.0.1:11434/v1.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BadBaseUrlError('The model address must start with http:// or https://.')
  }
  if (url.username || url.password) {
    throw new BadBaseUrlError('The model address cannot carry a user name or password.')
  }
  return text
}

const ONE_LINE_PATCH_FIELDS = [
  ['openrouter', 'openrouter_api_key'],
  ['preferredModel', 'preferred_model'],
  ['deepModel', 'deep_model'],
  ['visionModel', 'vision_model'],
  ['voiceModel', 'voice_model'],
  ['voiceName', 'voice_name'],
]

export async function saveModelKeys(vaultRoot, patch = {}, ctx = {}) {
  const env = ctx.env || process.env
  const secrets = appDataPaths(vaultRoot, env, ctx.platform).secrets
  const file = await readSecretsFile(secrets)
  // Checked before anything is written, so a bad address changes nothing.
  const baseUrl = patch.baseUrl != null ? cleanBaseUrl(patch.baseUrl) : null
  for (const [key, field] of ONE_LINE_PATCH_FIELDS) {
    if (patch[key] != null) file[field] = oneLine(patch[key])
  }
  if (patch.openai != null) {
    file.openai_api_key = oneLine(patch.openai)
    // The models this key may use (comma-separated), for the Models lists and the small helper model. Asked once, when the key is saved.
    file.openai_models = (await listOpenAiKeyModels(file.openai_api_key, ctx.openAiFetch || fetch)).join(',')
  }
  if (patch.voiceSummary != null) file.voice_summary = patch.voiceSummary === false ? 'false' : 'true'
  if (patch.provider != null) file.provider = EM_PROVIDERS.includes(patch.provider) ? patch.provider : ''
  // LLM calls go through OpenRouter; drop a key saved by older builds.
  delete file.gemini_api_key
  if (baseUrl != null) file.base_url = baseUrl
  await writeSecretFile(secrets, stringifyToml(file, '# Keys stay in OS app-data. Never copy this file into the vault.'))
  return loadModelKeys(vaultRoot, ctx)
}
