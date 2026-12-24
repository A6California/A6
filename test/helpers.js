import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export async function rmTempRoot(root) {
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
}

export async function tempCtx({ keepModelKeys = false, emProfile = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'a6-'))
  const vault = join(root, 'vault')
  // Dreaming (daily/weekly memory notes) and Em's feedback check-in stay off unless a test turns them on.
  const env = { ...process.env, A6_APPDATA: join(root, 'appdata'), HOME: root, A6_DREAMING: '0', A6_FEEDBACK_CHECKIN: '0' }
  // Tests run the Em people get (empowered, the default). A test that must pin a profile passes emProfile.
  if (emProfile) env.A6_EM_PROFILE = emProfile
  else delete env.A6_EM_PROFILE
  if (!keepModelKeys) {
    delete env.OPENROUTER_API_KEY
    delete env.A6_OPENROUTER_API_KEY
    delete env.A6_BASE_URL
    delete env.A6_MODEL
  }
  return { root, vault, env, ctx: { env, platform: 'linux' } }
}

export function sampleDocument(overrides = {}) {
  return {
    version: 2,
    shapes: {},
    pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
    currentPageId: 'page-1',
    ...overrides,
  }
}
