import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'

export const DEFAULT_VAULT_NAME = 'A6'
export const SERVE_HOST = '127.0.0.1'
export const SERVE_PORT = 7340
export const VAULT_FORMAT_VERSION = 1
export const DOCUMENT_VERSION = 2

export function defaultVaultPath(home = homedir()) {
  return join(home, 'Documents', DEFAULT_VAULT_NAME)
}

export function vaultIdFor(vaultRoot) {
  const normalized = resolve(vaultRoot).replace(/\\/g, '/').toLowerCase()
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16)
}

export function appDataRoot(env = process.env, platform = process.platform) {
  if (env.A6_APPDATA) return env.A6_APPDATA
  const home = env.HOME || homedir()
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'a6')
  }
  if (platform === 'win32') {
    return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'a6')
  }
  return join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'a6')
}

export function vaultAppData(vaultRoot, env = process.env, platform = process.platform) {
  return join(appDataRoot(env, platform), vaultIdFor(vaultRoot))
}

export function vaultPaths(vaultRoot) {
  const root = resolve(vaultRoot)
  return {
    root,
    canvases: join(root, 'canvases'),
    daily: join(root, 'canvases', 'daily'),
    home: join(root, 'canvases', 'home.json'),
    projects: join(root, 'canvases', 'projects'),
    assets: join(root, 'assets'),
    threads: join(root, 'threads'),
    comments: join(root, 'comments'),
    notes: join(root, 'notes'),
    memory: join(root, 'memory'),
    facts: join(root, 'memory', 'facts.jsonl'),
    episodes: join(root, 'memory', 'episodes.jsonl'),
    summaries: join(root, 'memory', 'summaries.jsonl'),
    skills: join(root, 'memory', 'skills.jsonl'),
    skillsDir: join(root, 'skills'),
    skillsConfig: join(root, '.a6', 'skills.json'),
    styles: join(root, 'styles'),
    editions: join(root, 'editions'),
    identity: join(root, 'memory', 'identity.json'),
    config: join(root, '.a6', 'config.toml'),
    schedules: join(root, '.a6', 'schedules.json'),
    readme: join(root, '.a6', 'README.md'),
  }
}

export function appDataPaths(vaultRoot, env = process.env, platform = process.platform) {
  const root = vaultAppData(vaultRoot, env, platform)
  return {
    root,
    sqlite: join(root, 'a6.sqlite'),
    view: join(root, 'view'),
    secrets: join(root, 'secrets.toml'),
    pending: join(root, 'pending'),
    turns: join(root, 'muse-turns.jsonl'),
    feedback: join(root, 'feedback.jsonl'),
    errors: join(root, 'errors.jsonl'),
    log: join(root, 'a6.log'),
    boardMarks: join(root, 'muse-board'),
    // Beta tester mode keeps a copy of each turn's full trace here (em-trace.js).
    traces: join(root, 'traces'),
  }
}

/** A board id is one file name. It never carries a path, so it cannot point outside the vault. */
function isFileNameId(id) {
  return typeof id === 'string' && id !== '' && id !== '.' && id !== '..' && !/[/\\\0]/.test(id)
}

export function canvasRelpath(kind, id) {
  if (kind === 'home') return 'canvases/home.json'
  if (kind !== 'daily' && kind !== 'project') throw new Error(`Unknown canvas kind: ${kind}`)
  if (!isFileNameId(id)) throw new Error('Board id is not a file name')
  return kind === 'daily' ? `canvases/daily/${id}.json` : `canvases/projects/${id}.json`
}

export function canvasFile(vaultRoot, kind, id) {
  return join(resolve(vaultRoot), canvasRelpath(kind, id).split('/').join(sep))
}

export function viewFile(vaultRoot, canvasId, env, platform) {
  return join(appDataPaths(vaultRoot, env, platform).view, `${canvasId}.json`)
}

/** Board ids never start with `_`, so this cannot clash with a view file. */
export function viewDefaultsFile(vaultRoot, env, platform) {
  return join(appDataPaths(vaultRoot, env, platform).view, '_defaults.json')
}
