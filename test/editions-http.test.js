import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleEditionsApi } from '../src/runtime/editions-http.js'
import { normalizeEdition, saveEdition } from '../src/vault/editions.js'
import { writeVaultSchedules } from '../src/vault/schedules.js'

const dirs = []
function makeTempDirs() {
  const root = mkdtempSync(join(tmpdir(), 'a6-editions-http-'))
  dirs.push(root)
  return { vaultRoot: join(root, 'vault'), appData: join(root, 'appdata') }
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true })
})

function fakeReq(method, url, body = null) {
  const chunks = body == null ? [] : [Buffer.from(JSON.stringify(body))]
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  req.headers = { 'content-type': 'application/json' }
  return req
}

function fakeRes() {
  const res = {
    status: 200,
    headers: {},
    body: '',
    writeHead(code, headers) {
      this.status = code
      this.headers = headers || {}
    },
    end(chunk = '') {
      this.body += String(chunk)
    },
    json() {
      return JSON.parse(this.body || '{}')
    },
  }
  return res
}

describe('Settings → Editions HTTP API (/api/editions)', () => {
  it('lists scheduled + on-demand Editions with rhythm data, specimen geometry, board titles, and legacy schedules', async () => {
    const { vaultRoot, appData } = makeTempDirs()
    const ctx = {
      env: { A6_APPDATA: appData },
      clock: () => new Date('2026-11-26T14:00:00Z'),
      timeZone: 'America/Los_Angeles',
    }

    mkdirSync(join(vaultRoot, 'canvases', 'projects'), { recursive: true })
    writeFileSync(
      join(vaultRoot, 'canvases', 'projects', 'research-papers.json'),
      JSON.stringify({ title: 'Research Papers', shapes: {} }),
    )

    await saveEdition(vaultRoot, normalizeEdition({
      id: 'hci-design-papers',
      name: 'HCI + Design papers',
      intent: 'Two flowing prose paragraphs on one fresh HCI paper from the last 7 days.',
      enabled: true,
      schedule: {
        type: 'weekdays',
        time: '05:00',
        timezone: 'America/Los_Angeles',
        daysOfWeek: [1, 2, 3, 4, 5],
        cron: '0 5 * * 1,2,3,4,5',
        human: 'Weekdays at 05:00 America/Los_Angeles',
      },
      specimen: {
        bounds: { w: 646, h: 900 },
        shapes: [{
          slotId: 's1',
          role: 'rewrite',
          type: 'document',
          dx: 0,
          dy: 0,
          w: 646,
          h: 900,
          props: { title: 'HCI + Design papers', content: '<h2>Thesis</h2><p>Body</p>', background: '#F5E9F3', shadow: false },
          example: { title: 'HCI + Design papers', headings: ['Thesis'], wordCount: 40 },
        }],
      },
    }))

    await saveEdition(vaultRoot, normalizeEdition({
      id: 'paper-card',
      name: 'Research Paper Card',
      intent: 'Distill one link into claim, method, why it matters, and source URL.',
      enabled: true,
      schedule: null,
      destination: { kind: 'board', boardId: 'project-research-papers' },
      specimen: {
        bounds: { w: 480, h: 420 },
        shapes: [{
          slotId: 's1',
          role: 'rewrite',
          type: 'document',
          dx: 0,
          dy: 0,
          w: 480,
          h: 420,
          props: { title: 'Paper Card', content: '<p>Body</p>' },
        }],
      },
    }))

    await writeVaultSchedules(vaultRoot, {
      enrollments: [{
        userRecipeId: 'user-relevant-arxiv-papers-1',
        enabled: true,
        schedule: '0 6 * * *',
        timezone: 'America/Los_Angeles',
      }],
      userRecipes: [{
        id: 'user-relevant-arxiv-papers-1',
        recipeConfig: {
          id: 'user-relevant-arxiv-papers-1',
          name: 'Relevant arXiv papers',
          intent: 'Find at most five recent arXiv papers.',
        },
      }],
    })

    const getRes = fakeRes()
    expect(await handleEditionsApi(fakeReq('GET', '/api/editions'), getRes, vaultRoot, ctx)).toBe(true)
    expect(getRes.status).toBe(200)
    const initial = getRes.json()
    expect(initial.editions).toHaveLength(2)

    const hci = initial.editions.find((e) => e.id === 'hci-design-papers')
    expect(hci).toMatchObject({
      id: 'hci-design-papers',
      name: 'HCI + Design papers',
      enabled: true,
      scheduled: true,
      schedule: { time: '05:00', days: [1, 2, 3, 4, 5] },
      swatch: '#F5E9F3',
      destinationKind: 'daily',
      destination: 'Daily board',
    })
    expect(hci.specimenPreview).toMatchObject({
      w: 646,
      h: 900,
      shapes: [{ dx: 0, dy: 0, w: 646, h: 900, type: 'document', role: 'rewrite', fill: '#F5E9F3' }],
    })

    const card = initial.editions.find((e) => e.id === 'paper-card')
    expect(card).toMatchObject({
      id: 'paper-card',
      scheduled: false,
      schedule: null,
      destinationKind: 'board',
      destination: 'Research Papers',
      destinationBoardId: 'project-research-papers',
    })

    expect(initial.legacySchedules).toHaveLength(1)
    expect(initial.legacySchedules[0]).toMatchObject({
      id: 'user-relevant-arxiv-papers-1',
      name: 'Relevant arXiv papers',
      enabled: true,
    })

    // Pause the Edition
    const pauseRes = fakeRes()
    await handleEditionsApi(fakeReq('POST', '/api/editions/action', { action: 'pause', id: 'hci-design-papers' }), pauseRes, vaultRoot, ctx)
    expect(pauseRes.status).toBe(200)
    expect(pauseRes.json().editions.find((e) => e.id === 'hci-design-papers').enabled).toBe(false)

    // Pause then remove the legacy schedule
    const legacyPauseRes = fakeRes()
    await handleEditionsApi(fakeReq('POST', '/api/editions/action', { action: 'legacy_pause', id: 'user-relevant-arxiv-papers-1' }), legacyPauseRes, vaultRoot, ctx)
    expect(legacyPauseRes.status).toBe(200)
    expect(legacyPauseRes.json().legacySchedules[0].enabled).toBe(false)

    const legacyRmRes = fakeRes()
    await handleEditionsApi(fakeReq('POST', '/api/editions/action', { action: 'legacy_remove', id: 'user-relevant-arxiv-papers-1' }), legacyRmRes, vaultRoot, ctx)
    expect(legacyRmRes.status).toBe(200)
    expect(legacyRmRes.json().legacySchedules).toHaveLength(0)

    // Trigger Run now
    const poke = vi.fn()
    const runRes = fakeRes()
    await handleEditionsApi(
      fakeReq('POST', '/api/editions/action', { action: 'run', id: 'hci-design-papers' }),
      runRes,
      vaultRoot,
      { ...ctx, jobRunner: { poke, readyBoards: async () => [] } },
    )
    expect(runRes.status).toBe(200)
    expect(runRes.json().ok).toBe(true)
    expect(poke).toHaveBeenCalledTimes(1)
  })
})
