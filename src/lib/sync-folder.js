import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, sep } from 'node:path'

const MARKERS = [
  { id: 'icloud', name: 'iCloud Drive', pattern: /\/(?:Mobile Documents|com~apple~CloudDocs|iCloud ?Drive)\//i },
  { id: 'dropbox', name: 'Dropbox', pattern: /\/(?:Dropbox(?: \([^)]+\))?|CloudStorage\/Dropbox-[^/]+)\//i },
  { id: 'onedrive', name: 'OneDrive', pattern: /\/(?:OneDrive(?: - [^/]+)?|CloudStorage\/OneDrive-[^/]+)\//i },
  { id: 'google-drive', name: 'Google Drive', pattern: /\/(?:Google ?Drive|CloudStorage\/GoogleDrive-[^/]+)\//i },
]

function syncProvider(vaultRoot) {
  const path = `/${String(vaultRoot).replace(/\\/g, '/')}/`
  return MARKERS.find(({ pattern }) => pattern.test(path))
}

export function detectSyncFolder(vaultRoot) {
  return syncProvider(vaultRoot)?.id ?? null
}

export function syncFolderWarning(vaultRoot) {
  const provider = syncProvider(vaultRoot)
  if (!provider) return null
  return `This vault is in ${provider.name}. Editing the same board on two devices can create conflicting copies. Wait for sync to finish before switching devices.`
}

// The iCloud entry can point back to ~/Documents or ~/Desktop. An unrelated
// folder of the same name in iCloud is insufficient evidence of syncing.
async function iCloudMirror(vaultRoot, home) {
  const folder = relative(home, vaultRoot).split(sep)[0]
  if (folder !== 'Desktop' && folder !== 'Documents') return null
  const cloud = join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', folder)
  try {
    const [local, mirror] = await Promise.all([stat(join(home, folder)), stat(cloud)])
    return local.dev === mirror.dev && local.ino === mirror.ino ? syncFolderWarning(cloud) : null
  } catch {
    return null
  }
}

export async function readSyncFolderWarning(vaultRoot, { env = process.env, platform = process.platform } = {}) {
  const direct = syncFolderWarning(vaultRoot)
  if (direct) return direct
  const resolved = await realpath(vaultRoot).catch(() => null)
  if (!resolved) return null
  const warning = syncFolderWarning(resolved)
  if (warning || platform !== 'darwin') return warning
  // Either spelling can be the one under ~/Documents: the vault path itself, or
  // where an alias elsewhere leads. HOME is resolved too, to compare like with like.
  const home = env.HOME || homedir()
  return await iCloudMirror(vaultRoot, home)
    ?? iCloudMirror(resolved, await realpath(home).catch(() => home))
}

// Only a sync client writes these, so the name alone is enough.
const MARKED_COPY = /\bconflicted copy\b|\((?:case|selective sync) conflict(?: \d+)?\)/i
// iCloud writes "name 2.ext", Google Drive "name (1).ext". People name files this
// way too ("roadmap 2.json"), so these count only beside "name.ext". 1-99 leaves years alone.
const NUMBERED_COPY = /^(.+?) (?:[2-9]|[1-9]\d|\([1-9]\d?\))(\.[^.]+)$/

function isSyncConflictFile(name, siblings) {
  if (MARKED_COPY.test(name)) return true
  const copy = NUMBERED_COPY.exec(name)
  return copy !== null && siblings.has(copy[1] + copy[2])
}

/** The names in one folder, without the copies a sync client made. */
export function withoutSyncConflicts(names) {
  const siblings = new Set(names)
  return names.filter((name) => !isSyncConflictFile(name, siblings))
}
