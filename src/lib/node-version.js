// better-sqlite3 13 (the first that builds for the Mac app's Electron) needs Node 22.
const MIN_MAJOR = 22

export function nodeMajor(version = process.versions.node) {
  return Number(String(version).split('.')[0])
}

export function assertSupportedNode(version = process.versions.node) {
  const major = nodeMajor(version)
  if (!Number.isFinite(major) || major < MIN_MAJOR) {
    const error = new Error(`A6 needs Node ${MIN_MAJOR} or newer (you have ${version}). https://nodejs.org/`)
    error.code = 'A6_NODE_VERSION'
    throw error
  }
}
