// Mac sync step 1 (A6-564): the nightly backup pushes card changes instead
// of whole boards for accounts on sync v2. A fake Beta applies them with the
// same field-by-field rules as HawkHill server/boards/v2/records.js.
import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveAsset, saveCanvas } from '../src/storage/store.js'
import { finishConnect, startConnect } from '../src/sync/cloud-auth.js'
import { runCloudSync } from '../src/sync/cloud-push.js'
import { readCardState } from '../src/sync/card-push.js'
import { bootstrapLastSent, cardChanges } from '../src/sync/card-push.js'
import { cardsOfSnapshot } from '../src/sync/card-diff.js'
import { rmTempRoot, sampleDocument, tempCtx } from './helpers.js'

const clean = []
afterEach(async () => {
  while (clean.length) await clean.pop()()
})

const ORIGIN = 'https://beta.test'
const REDIRECT = 'http://127.0.0.1:7340/api/cloud/callback'

function setPath(data, path, value) {
  const [head, sub] = path.split('.')
  if (sub === undefined) data[head] = value
  else data[head] = { ...(data[head] || {}), [sub]: value }
}
function unsetPath(data, path) {
  const [head, sub] = path.split('.')
  if (sub === undefined) delete data[head]
  else if (data[head]) { data[head] = { ...data[head] }; delete data[head][sub] }
}

/** Fake A6 Beta: OAuth, assets, whole-board push (with side copies) and card push. */
function fakeBeta({ v2 = true, refuseAssets = false } = {}) {
  const beta = { v2, refuseAssets, boards: {}, cards: {}, calls: [], nextTime: 1, failNextCardPushAfterApply: false }
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body })
  const board = (cid) => (beta.cards[cid] ||= { seq: 0, records: new Map(), lastMid: {} })
  beta.view = (cid) => {
    const out = {}
    for (const r of board(cid).records.values()) if (!r.deleted && r.kind === 'shape') out[r.id] = r.data
    return out
  }
  beta.webEdit = (cid, mutate) => {
    const b = board(cid)
    b.seq += 1
    mutate(b.records, b.seq)
    // Like the real server: a web edit rebuilds canvas:* with a new stamp.
    if (beta.boards[cid]) beta.boards[cid] = { ...beta.boards[cid], updatedAt: `web-${b.seq}` }
  }
  beta.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname
    const body = init.body ? JSON.parse(init.body) : {}
    beta.calls.push({ path, body })
    if (path === '/api/mcp/oauth/register') return json(201, { client_id: 'client-1', redirect_uris: body.redirect_uris })
    if (path === '/api/mcp/oauth/token') return json(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', scope: 'boards:read boards:sync offline_access' })
    if (path === '/api/sync/push-asset') {
      if (beta.refuseAssets) return json(413, { error: 'too large' })
      return json(200, { success: true, url: `https://blob.test/${body.sha256}.png` })
    }
    if (path === '/api/sync/push-board') {
      if (beta.failNextBoardPush) {
        beta.failNextBoardPush = false
        return json(500, { error: 'board push failed' })
      }
      const updatedAt = `t${beta.nextTime++}`
      const existing = beta.boards[body.canvasId]
      if (!existing || (body.baseUpdatedAt && body.baseUpdatedAt === existing.updatedAt)) {
        beta.boards[body.canvasId] = { snapshot: body.snapshot, updatedAt }
        return json(200, { success: true, status: existing ? 'updated' : 'created', canvasId: body.canvasId, updatedAt, listed: true })
      }
      const side = `project-from-mac-${body.canvasId}`
      beta.boards[side] = { snapshot: body.snapshot, updatedAt }
      return json(200, { success: true, status: 'side-copy', canvasId: side, updatedAt, listed: true })
    }
    if (path === '/api/sync/push-cards') {
      if (!beta.v2) return json(409, { error: 'Card sync is not on for this account', code: 'SYNC_V2_OFF' })
      const b = board(body.canvasId)
      const muts = (body.mutations || []).filter((m) => m.mid > (b.lastMid[body.clientId] || 0))
      if (muts.length) {
        b.seq += 1
        for (const m of muts) {
          const key = `${m.kind}:${m.id}`
          const r = b.records.get(key)
          if (m.op === 'delete') { if (r && !r.deleted) Object.assign(r, { deleted: true, rev: b.seq }); continue }
          if (m.op === 'restore') { b.records.set(key, { kind: m.kind, id: m.id, rev: b.seq, deleted: false, data: { ...(r?.data || {}), ...(m.data || {}) } }); continue }
          if (r?.deleted) continue
          if (m.op === 'put') { b.records.set(key, { kind: m.kind, id: m.id, rev: b.seq, deleted: false, data: { ...m.data } }); continue }
          if (!r) continue
          const data = { ...r.data }
          for (const [p, v] of Object.entries(m.set || {})) setPath(data, p, v)
          for (const p of m.unset || []) unsetPath(data, p)
          Object.assign(r, { data, rev: b.seq })
        }
        b.lastMid[body.clientId] = muts[muts.length - 1].mid
        if (beta.failNextCardPushAfterApply) {
          beta.failNextCardPushAfterApply = false
          return json(500, { error: 'answer lost' })
        }
      }
      const since = body.sinceSeq || 0
      const records = [...b.records.values()].filter((r) => r.rev > since)
        .map((r) => (r.deleted ? { kind: r.kind, id: r.id, rev: r.rev, deleted: true } : { kind: r.kind, id: r.id, rev: r.rev, data: r.data }))
      return json(200, { success: true, status: 'pushed', canvasId: body.canvasId, seq: b.seq, full: since === 0, records, lastMutationId: muts.length ? muts[muts.length - 1].mid : null, rejected: [], conflicts: 0, listed: true })
    }
    return json(404, { error: 'Not found' })
  }
  return beta
}

async function setup(opts) {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  t.env.A6_BETA_ORIGIN = ORIGIN
  await initVault(t.vault, t.ctx)
  t.beta = fakeBeta(opts)
  const { authorizeUrl } = await startConnect(t.vault, { redirectUri: REDIRECT, fetchImpl: t.beta.fetch }, t.ctx)
  await finishConnect(t.vault, { code: 'c', state: new URL(authorizeUrl).searchParams.get('state'), fetchImpl: t.beta.fetch }, t.ctx)
  t.sync = () => runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
  t.rev = null
  t.save = async (shapes) => {
    const saved = await saveCanvas(t.vault, { kind: 'daily', id: '2026-11-19', snapshot: sampleDocument({ shapes }), ...(t.rev != null ? { expectedRev: t.rev } : {}) }, t.ctx)
    t.rev = saved.contentRev ?? saved.rev
    return saved
  }
  t.pushes = (path) => t.beta.calls.filter((c) => c.path === path)
  return t
}

const CID = 'daily-2026-11-19'
const note = (id, text, x = 0) => ({ id, type: 'note', x, y: 0, props: { text } })

describe('Mac backup, card by card (sync v2)', () => {
  it('first backup sends the cards, not a whole board', async () => {
    const t = await setup()
    await t.save({ a: note('a', 'from the Mac') })
    const run = await t.sync()
    expect(run.ok).toBe(true)
    expect(run.lastRun.updated).toBe(1)
    expect(t.pushes('/api/sync/push-board')).toHaveLength(0)
    expect(t.beta.view(CID).a.props.text).toBe('from the Mac')
  })

  it('a Mac move and a web text edit on the same card both stay, with no side copy', async () => {
    const t = await setup()
    await t.save({ a: note('a', 'one') })
    await t.sync()
    t.beta.webEdit(CID, (records, seq) => {
      const r = records.get('shape:a')
      r.data = { ...r.data, props: { text: 'edited on the web' } }
      r.rev = seq
    })
    await t.save({ a: note('a', 'one', 400) })
    const run = await t.sync()
    expect(run.lastRun.sideCopies).toBe(0)
    expect(t.beta.view(CID).a).toMatchObject({ x: 400, props: { text: 'edited on the web' } })
    const last = t.pushes('/api/sync/push-cards').at(-1).body.mutations
    expect(last).toEqual([expect.objectContaining({ op: 'patch', id: 'a', set: { x: 400 }, unset: [] })])
    expect(Object.keys(t.beta.boards)).toEqual([])
  })

  it('a Mac delete is sent as a delete', async () => {
    const t = await setup()
    await t.save({ a: note('a', 'one'), b: note('b', 'two') })
    await t.sync()
    await t.save({ a: note('a', 'one') })
    await t.sync()
    expect(Object.keys(t.beta.view(CID))).toEqual(['a'])
  })

  it('an unchanged board sends nothing', async () => {
    const t = await setup()
    await t.save({ a: note('a', 'one') })
    await t.sync()
    const before = t.pushes('/api/sync/push-cards').length
    expect((await t.sync()).lastRun.unchanged).toBe(1)
    expect(t.pushes('/api/sync/push-cards')).toHaveLength(before)
  })

  it('falls back to the whole-board backup for an account not on sync v2', async () => {
    const t = await setup({ v2: false })
    await t.save({ a: note('a', 'one') })
    const run = await t.sync()
    expect(run.lastRun.created).toBe(1)
    expect(t.pushes('/api/sync/push-board')).toHaveLength(1)
    expect(t.beta.boards[CID].snapshot.shapes.a.props.text).toBe('one')
  })

  it('holds a card whose image did not upload, instead of sending an empty image', async () => {
    const t = await setup({ refuseAssets: true })
    const png = Buffer.from('89504e470d0a1a0a', 'hex')
    const asset = await saveAsset(t.vault, png, 'image/png', t.ctx)
    await t.save({ a: note('a', 'one'), i: { id: 'i', type: 'image', props: { src: asset.href } } })
    await t.sync()
    expect(t.beta.view(CID).a).toBeTruthy()
    expect(t.beta.view(CID).i).toBeUndefined()
    const sent = JSON.stringify(t.pushes('/api/sync/push-cards').map((c) => c.body.mutations))
    expect(sent).not.toContain('"src":""')

    // Once the image uploads, the card goes up with its real address.
    t.beta.refuseAssets = false
    await t.save({ a: note('a', 'two'), i: { id: 'i', type: 'image', props: { src: asset.href } } })
    await t.sync()
    expect(t.beta.view(CID).i.props.src).toBe(`https://blob.test/${asset.hash}.png`)
  })

  it('never reuses change ids after a push whose answer was lost', async () => {
    const t = await setup()
    await t.save({ a: note('a', 'one') })
    await t.sync()
    t.beta.failNextCardPushAfterApply = true
    await t.save({ a: note('a', 'two') })
    expect((await t.sync()).ok).toBe(false)
    await t.save({ a: note('a', 'three') })
    await t.sync()
    // The third edit must not be taken for a repeat of the lost one.
    expect(t.beta.view(CID).a.props.text).toBe('three')
    const state = await readCardState(t.vault, CID, t.env, 'linux')
    expect(state.nextMid).toBeGreaterThan(3)
  })
})

describe('first card push of a board that was backed up whole before', () => {
  const mac = (shapes) => cardsOfSnapshot({ shapes })
  const rec = (id, data, deleted = false) => (deleted ? { kind: 'shape', id, deleted: true } : { kind: 'shape', id, data })

  it('does not push a stale Mac copy over a web edit when the Mac did not change', () => {
    const { lastSent, ambiguous } = bootstrapLastSent(mac({ a: note('a', 'old') }), [rec('a', note('a', 'web'))], true)
    expect(ambiguous).toEqual([])
    const { changes } = cardChanges({ lastSent, sentKeys: new Set(lastSent.keys()), seq: 3, nextMid: 1 }, mac({ a: note('a', 'old') }))
    expect(changes).toEqual([])
  })

  it('sends a card that is new on the Mac, but not one deleted on the web', () => {
    const { lastSent } = bootstrapLastSent(mac({ n: note('n', 'new'), d: note('d', 'gone') }), [rec('d', null, true)], false)
    const { changes } = cardChanges({ lastSent, sentKeys: new Set(lastSent.keys()), seq: 3, nextMid: 1 }, mac({ n: note('n', 'new'), d: note('d', 'gone') }))
    expect(changes.map((c) => [c.op, c.id])).toEqual([['put', 'n']])
  })

  it('flags a shared card that differs when the Mac also changed, so it keeps one side copy', () => {
    const { ambiguous } = bootstrapLastSent(mac({ a: note('a', 'mac') }), [rec('a', note('a', 'web'))], false)
    expect(ambiguous).toEqual(['shape:a'])
  })

  /** Whole-board backup while off v2, then v2 on with the web and the Mac both editing card a. */
  async function ambiguousBoard(opts) {
    const t = await setup({ v2: false, ...opts })
    await t.save({ a: note('a', 'v1') })
    await t.sync()
    t.beta.v2 = true
    t.beta.webEdit(CID, (records, seq) => records.set('shape:a', { kind: 'shape', id: 'a', rev: seq, data: note('a', 'web') }))
    return t
  }

  it('does not mark Mac edits as sent when the side copy fails; the next backup retries it', async () => {
    const t = await ambiguousBoard()
    await t.save({ a: note('a', 'mac edit') })
    t.beta.failNextBoardPush = true
    expect((await t.sync()).ok).toBe(false)
    expect(await readCardState(t.vault, CID, t.env, 'linux')).toBeNull()

    const retry = await t.sync()
    expect(retry.ok).toBe(true)
    expect(retry.lastRun.sideCopies).toBe(1)
    expect(t.beta.boards[`project-from-mac-${CID}`].snapshot.shapes.a.props.text).toBe('mac edit')
    expect(await readCardState(t.vault, CID, t.env, 'linux')).not.toBeNull()
  })

  it('never sends an empty image through the side copy; it waits until the image uploads', async () => {
    const t = await ambiguousBoard()
    const png = Buffer.from('89504e470d0a1a0a', 'hex')
    const asset = await saveAsset(t.vault, png, 'image/png', t.ctx)
    t.beta.refuseAssets = true
    await t.save({ a: note('a', 'mac edit'), i: { id: 'i', type: 'image', props: { src: asset.href } } })
    const run = await t.sync()
    expect(run.ok).toBe(false)
    expect(run.lastRun.firstError).toMatch(/image did not upload/)
    const boardPosts = JSON.stringify(t.pushes('/api/sync/push-board').map((c) => c.body.snapshot))
    expect(boardPosts).not.toContain('"src":""')
    expect(await readCardState(t.vault, CID, t.env, 'linux')).toBeNull()

    t.beta.refuseAssets = false
    expect((await t.sync()).ok).toBe(true)
    expect(t.beta.boards[`project-from-mac-${CID}`].snapshot.shapes.i.props.src).toBe(`https://blob.test/${asset.hash}.png`)
  })

  it('keeps one side copy in that case, and later edits go up card by card', async () => {
    const t = await setup({ v2: false })
    await t.save({ a: note('a', 'v1') })
    await t.sync() // whole-board backup while the account was not on v2
    // The account moves to v2; the web edited the card, and so did the Mac.
    t.beta.v2 = true
    t.beta.webEdit(CID, (records, seq) => records.set('shape:a', { kind: 'shape', id: 'a', rev: seq, data: note('a', 'web') }))
    await t.save({ a: note('a', 'mac') })
    const run = await t.sync()
    expect(run.lastRun.sideCopies).toBe(1)
    expect(t.beta.view(CID).a.props.text).toBe('web')

    await t.save({ a: note('a', 'mac', 50) })
    await t.sync()
    expect(t.beta.view(CID).a).toMatchObject({ x: 50, props: { text: 'web' } })
  })
})
