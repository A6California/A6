import { DOCUMENT_VERSION } from '../lib/paths.js'

const DATA_URL = /^data:/i

export class DataUrlRejectedError extends Error {
  constructor(message = 'data: URLs are not allowed on save; store assets as a6-asset://') {
    super(message)
    this.name = 'DataUrlRejectedError'
    this.code = 'DATA_URL_REJECTED'
  }
}

export class StaleRevError extends Error {
  constructor(expected, found) {
    super(`Canvas rev mismatch: disk is ${expected}, write had ${found}`)
    this.name = 'StaleRevError'
    this.code = 'STALE_REV'
    this.expected = expected
    this.found = found
  }
}

export function assertNoDataUrls(snapshot) {
  const shapes = snapshot?.shapes ?? {}
  for (const shape of Object.values(shapes)) {
    const src = shape?.props?.src
    if (typeof src === 'string' && DATA_URL.test(src)) {
      throw new DataUrlRejectedError(`Shape ${shape.id} has a data: src`)
    }
  }
}

const holdsLeaf = (raw) => Object.values(raw?.shapes ?? {}).some((shape) => Boolean(shape?.meta?.dailyLeaf))

/**
 * The mark that a daily board was given its calendar leaf, for the next write.
 * Once in the file it stays, whatever a window sends. A board from before the
 * mark gets it when its leaf is taken off, so the leaf does not come back.
 */
export function dailyLeafMark(next, onDisk) {
  const given = next?.dailyLeaf === true || onDisk?.dailyLeaf === true || (holdsLeaf(onDisk) && !holdsLeaf(next))
  return given ? { dailyLeaf: true } : {}
}

export function migrateDocument(raw) {
  if (!raw || typeof raw !== 'object') {
    return { document: emptyDocument(), view: defaultView(), migrated: true }
  }
  const version = raw.version ?? 1
  const view = raw.camera || raw.selection
    ? {
        camera: raw.camera ?? { x: 0, y: 0, z: 1 },
        selection: raw.selection ?? [],
      }
    : defaultView()

  const document = {
    version: DOCUMENT_VERSION,
    shapes: raw.shapes ?? {},
    pages: raw.pages ?? { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
    currentPageId: raw.currentPageId ?? 'page-1',
    title: raw.title ?? null,
    starred: Boolean(raw.starred),
    archived: Boolean(raw.archived),
    rev: Number.isInteger(raw.rev) ? raw.rev : 0,
    // Last write that changed shapes or pages. Renames, stars and archives
    // bump `rev` but not this, so an open canvas does not read them as
    // someone else editing the board. Older files: same as rev.
    contentRev: Number.isInteger(raw.contentRev) ? raw.contentRev : (Number.isInteger(raw.rev) ? raw.rev : 0),
    // When the board was made. Boards from before this field have none.
    ...(Number.isFinite(raw.createdAt) ? { createdAt: raw.createdAt } : {}),
    ...dailyLeafMark(raw, null),
  }
  const migrated = version !== DOCUMENT_VERSION || Boolean(raw.camera) || Boolean(raw.selection)
  return { document, view, migrated }
}

export function emptyDocument() {
  return {
    version: DOCUMENT_VERSION,
    shapes: {},
    pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
    currentPageId: 'page-1',
    title: null,
    starred: false,
    archived: false,
    rev: 0,
    contentRev: 0,
  }
}

export function defaultView() {
  return { camera: { x: 0, y: 0, z: 1 }, selection: [] }
}

export function documentForWrite(snapshot) {
  assertNoDataUrls(snapshot)
  const { document } = migrateDocument(snapshot)
  if (Object.prototype.hasOwnProperty.call(document, 'camera')) {
    throw new Error('camera must not be stored in the vault document')
  }
  return document
}
