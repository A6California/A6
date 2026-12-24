import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendCaptureTelemetry,
  captureTelemetryEnabled,
  captureTelemetryPath,
  readCaptureTelemetry,
  summarizeCaptureTelemetry,
} from './capture-telemetry.js'

describe('capture-telemetry', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function makeCtx() {
    const root = await mkdtemp(join(tmpdir(), 'a6-cap-tel-'))
    clean.push(root)
    return {
      vault: join(root, 'vault'),
      ctx: { env: { ...process.env, A6_APPDATA: join(root, 'appdata'), HOME: root }, platform: 'linux' },
    }
  }

  it('appends and reads compact capture/hunt telemetry rows in app-data', async () => {
    const { vault, ctx } = await makeCtx()
    await appendCaptureTelemetry(vault, {
      kind: 'capture_page',
      surfaceId: 'project-bags',
      turnId: 't1',
      ms: 2100,
      placed: true,
      args: { target: 'assets', maxImages: 2, secretBlob: 'ignore-me', focus: 'canvas tote' },
      pages: [
        { url: 'https://shop.example/a?token=signed123#frag', status: 'captured', ms: 900, images: 2, rescued: 1 },
        { url: 'https://blocked.example/b', status: 'blocked', reason: 'http-403', httpStatus: 403, ms: 300 },
      ],
    }, ctx)
    await appendCaptureTelemetry(vault, {
      kind: 'reference_hunt',
      surfaceId: 'project-bags',
      turnId: 't2',
      ms: 5400,
      placed: false,
      args: { frame: 'image', count: 9 },
      pages: [{ url: 'https://slow.example/c', status: 'timeout', reason: 'page', ms: 4000 }],
      hunt: { cast: 15, opened: 8, keepers: 5, held: 4, swaps: 1, failed: 1, extraField: 'drop' },
    }, ctx)

    const rows = await readCaptureTelemetry(vault, ctx)
    expect(rows).toHaveLength(2)
    expect(rows[0].pages[0].url).toBe('https://shop.example/a')
    expect(rows[0].pages[0].host).toBe('shop.example')
    expect(rows[0].pages[0].rescued).toBe(1)
    expect(rows[0].args.secretBlob).toBeUndefined()
    expect(rows[1].hunt.extraField).toBeUndefined()
    expect(captureTelemetryEnabled({})).toBe(false)
    expect(captureTelemetryEnabled({ A6_CAPTURE_TELEMETRY: '1' })).toBe(true)

    const summary = summarizeCaptureTelemetry(rows)
    expect(summary).toMatchObject({
      totalRuns: 2,
      byKind: { capture_page: 1, reference_hunt: 1 },
      pagesTotal: 3,
      capturedPages: 1,
      blockedPages: 1,
      timeoutPages: 1,
      emptyPages: 0,
      crossOriginRescued: 1,
      avgMs: 3750,
    })
    expect(summary.topReasons[0]).toEqual({ key: 'http-403', count: 1 })
    expect(summary.topFailingHosts.map((x) => x.key)).toEqual(['blocked.example', 'slow.example'])
  })

  it('ignores missing files and malformed jsonl lines', async () => {
    const { vault, ctx } = await makeCtx()
    expect(await readCaptureTelemetry(vault, ctx)).toEqual([])
    await appendCaptureTelemetry(vault, { kind: 'capture_page', pages: [] }, ctx)
    const file = captureTelemetryPath(vault, ctx.env, ctx.platform)
    await writeFile(file, '{"kind":"capture_page","ms":100,"pages":[]}\n{bad json\n', 'utf8')
    const rows = await readCaptureTelemetry(vault, ctx)
    expect(rows).toHaveLength(1)
    expect(summarizeCaptureTelemetry(rows).totalRuns).toBe(1)
  })
})
