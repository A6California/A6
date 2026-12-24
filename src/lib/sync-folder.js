const MARKERS = [
  { id: 'icloud', test: (p) => /\/Mobile Documents\/|\/Library\/Mobile Documents\/|\/iCloud Drive\//i.test(p) || p.includes('com~apple~CloudDocs') },
  { id: 'dropbox', test: (p) => /\/dropbox\//i.test(p) },
  { id: 'onedrive', test: (p) => /\/onedrive\//i.test(p) || /\/OneDrive\//.test(p) },
  { id: 'google-drive', test: (p) => /\/google drive\//i.test(p) || /\/GoogleDrive\//.test(p) },
]

export function detectSyncFolder(vaultRoot) {
  const path = String(vaultRoot).replace(/\\/g, '/')
  for (const marker of MARKERS) {
    if (marker.test(path)) return marker.id
  }
  return null
}

export function syncFolderWarning(vaultRoot) {
  const kind = detectSyncFolder(vaultRoot)
  if (!kind) return null
  return `Vault is inside ${kind}. That is allowed — WAL SQLite lives in OS app-data, not in this folder — but sync clients can still conflict on JSON. Prefer git init as backup.`
}
