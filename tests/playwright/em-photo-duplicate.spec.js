/**
 * Real-browser proof for `emboard-2` photo duplication (#532):
 * when Em duplicates a real vault-backed photo via `change_board`, the copy
 * lands as a distinct item with its bitmap intact (`naturalWidth > 0`, valid
 * asset src), the original photo and unrelated neighbours stay untouched and
 * unmoved, and both photos survive a full page reload from the vault.
 *
 * Runs against a real isolated local runtime (`startServer` on port 0) with a
 * local `127.0.0.1:0` mock model endpoint. Zero external network calls.
 */
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { PNG } from 'pngjs'
import { initVault } from '../../src/commands/init.js'
import { startServer } from './helpers/ownServer.js'
import { createProjectBoard, saveCanvas } from '../../src/storage/store.js'
import { putAsset } from '../../src/vault/assets.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'

function makeTestPng(width, height) {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (width * y + x) << 2
      const stripe = y >= Math.floor(height / 3) && y < Math.floor(height / 2)
      png.data[i] = stripe ? 29 : 224
      png.data[i + 1] = stripe ? 29 : 138
      png.data[i + 2] = stripe ? 31 : 60
      png.data[i + 3] = 255
    }
  }
  return PNG.sync.write(png)
}

function startMockModelServer(handler) {
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { body = {} }
      handler({ body, req, res })
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () => {
          server.closeAllConnections?.()
          return new Promise((done) => server.close(done))
        },
      })
    })
  })
}

function replyJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
}

function assistantMessage(content, toolCalls = undefined) {
  return {
    choices: [{
      message: {
        role: 'assistant',
        content,
        ...(toolCalls ? { tool_calls: toolCalls } : {}),
      },
    }],
  }
}

function lastToolResult(messages = []) {
  const toolMsg = [...messages].reverse().find((m) => m.role === 'tool')
  if (!toolMsg) return null
  const text = Array.isArray(toolMsg.content)
    ? toolMsg.content.find((part) => part?.type === 'text')?.text || ''
    : String(toolMsg.content || '')
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function hasImageUrlPart(message) {
  return Array.isArray(message?.content)
    && message.content.some((part) => part?.type === 'image_url')
}

function isDescribeImageRequest(body) {
  if (Array.isArray(body?.tools) && body.tools.length > 0) return false
  const messages = Array.isArray(body?.messages) ? body.messages : []
  return messages.some((m) => m?.role === 'user' && hasImageUrlPart(m))
}

function isEmTurnRequest(body) {
  if (Array.isArray(body?.tools) && body.tools.some((t) => t?.function?.name === 'change_board')) {
    return true
  }
  return lastToolResult(body?.messages) !== null
}

async function waitForBoardReady(page, expectedShapeCount) {
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
  await page.waitForFunction(() => typeof window.__canvasStore === 'function', { timeout: 20_000 })
  await expect.poll(
    () => page.evaluate(() => Object.keys(window.__canvasStore().shapes || {}).length),
    { timeout: 15_000 },
  ).toBe(expectedShapeCount)
}

async function expectPhotoLoaded(page, shapeId, { width, height, hash }) {
  const face = page.locator(`.nce-shape[data-id="${shapeId}"] .nce-image[data-nce-image-ready="1"]`)
  await expect(face).toBeVisible({ timeout: 15_000 })
  const imgState = await face.locator('img').first().evaluate((img) => ({
    complete: img.complete,
    naturalWidth: img.naturalWidth,
    naturalHeight: img.naturalHeight,
    src: img.getAttribute('src') || '',
  }))
  expect(imgState.complete).toBe(true)
  expect(imgState.naturalWidth).toBe(width)
  expect(imgState.naturalHeight).toBe(height)
  expect(imgState.src).toContain(hash)
}

async function sendEmTurn(page, text) {
  const assistantMessages = page.getByTestId('em-message-assistant')
  const beforeCount = await assistantMessages.count()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled({ timeout: 15_000 })
  await input.fill(text)
  await input.press('Enter')
  await expect.poll(() => assistantMessages.count(), { timeout: 25_000 }).toBeGreaterThan(beforeCount)
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0, { timeout: 25_000 })
  await expect(input).toBeEnabled({ timeout: 15_000 })
  return assistantMessages.last()
}

test('Em duplicates a vault-backed photo via change_board with bitmap intact, original untouched, and both survive reload', async ({ page }) => {
  test.setTimeout(90_000)
  const t = await tempCtx()
  let round = 0
  let observedToolResult = null

  const mock = await startMockModelServer(({ body, res }) => {
    // Isolate background image captioning (/api/canvas/describe-image) and any other
    // non-Em requests so they never advance Em's turn counter, overwrite observedToolResult,
    // or mutate photo-1.meta.visualSummary mid-test.
    if (isDescribeImageRequest(body)) {
      replyJson(res, 503, { error: { message: 'Background image captioning disabled in mock' } })
      return
    }
    if (!isEmTurnRequest(body)) {
      replyJson(res, 503, { error: { message: 'Unexpected non-Em model request in mock' } })
      return
    }
    round += 1
    if (round === 1) {
      replyJson(res, 200, assistantMessage('', [{
        id: 'cb-dup-photo-1',
        type: 'function',
        function: {
          name: 'change_board',
          arguments: JSON.stringify({
            goal: 'Duplicate the studio photo beside the original',
            changes: [{ op: 'duplicate', id: 'photo-1' }],
          }),
        },
      }]))
      return
    }
    observedToolResult = lastToolResult(body.messages)
    replyJson(res, 200, assistantMessage('Duplicated the studio photo beside the original.'))
  })

  let started = null
  try {
    await initVault(t.vault, t.ctx)
    const pngBytes = makeTestPng(240, 160)
    const asset = await putAsset(t.vault, pngBytes, 'image/png')
    const board = await createProjectBoard(t.vault, { title: 'Photo duplicate' }, t.ctx)
    const initialPhoto = {
      id: 'photo-1',
      type: 'image',
      x: 100,
      y: 120,
      w: 240,
      h: 160,
      rotation: 0,
      props: {
        src: asset.href,
        alt: 'Studio reference',
        fit: 'contain',
        matteFrame: true,
        naturalW: 240,
        naturalH: 160,
      },
    }
    const neighborNote = {
      id: 'note-keep',
      type: 'note',
      x: 100,
      y: 360,
      w: 220,
      h: 160,
      props: { content: 'Do not move this note', variant: 'sticky', color: 'yellow' },
    }
    await saveCanvas(t.vault, {
      kind: 'project',
      id: board.id,
      title: 'Photo duplicate',
      expectedRev: board.rev ?? 1,
      snapshot: {
        version: 2,
        currentPageId: 'page-1',
        pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
        camera: { x: 0, y: 0, z: 1 },
        shapes: {
          'photo-1': { pageId: 'page-1', zIndex: 1, ...initialPhoto },
          'note-keep': { pageId: 'page-1', zIndex: 2, ...neighborNote },
        },
      },
    }, t.ctx)

    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: {
        ...t.env,
        A6_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        A6_JEV_PREFLIGHT: '0',
        A6_NOD: '0',
        A6_PORT: '',
      },
      jobRunner: false,
      jevFetch: async () => { throw new Error('offline') },
    })

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`http://127.0.0.1:${started.port}/project/${board.id}`)
    await waitForBoardReady(page, 2)

    // Precondition: original vault-backed photo renders with full bitmap dimensions.
    await expectPhotoLoaded(page, 'photo-1', { width: 240, height: 160, hash: asset.hash })
    const beforeShapes = await page.evaluate(() => JSON.parse(JSON.stringify(window.__canvasStore().shapes)))

    // Ask Em to duplicate the photo through the real Em chat panel.
    await page.getByTestId('em-toggle').click()
    const reply = await sendEmTurn(page, 'Duplicate the studio photo beside it.')
    await expect(reply).toContainText('Duplicated the studio photo beside the original.')
    await expect(page.getByTestId('em-trace-missed')).toHaveCount(0)

    expect(observedToolResult).toMatchObject({
      ok: true,
      landed: true,
      confirmed: true,
    })
    expect(observedToolResult.createdIds).toHaveLength(1)
    const copyId = observedToolResult.createdIds[0]
    expect(copyId).not.toBe('photo-1')

    // Live store check: distinct copy beside original; original and neighbor completely untouched.
    const afterShapes = await page.evaluate(() => JSON.parse(JSON.stringify(window.__canvasStore().shapes)))
    expect(Object.keys(afterShapes)).toHaveLength(3)
    const origAfter = afterShapes['photo-1']
    const copyAfter = afterShapes[copyId]
    expect(origAfter).toEqual(beforeShapes['photo-1'])
    expect(afterShapes['note-keep']).toEqual(beforeShapes['note-keep'])
    expect(copyAfter).toBeTruthy()
    expect(copyAfter.type).toBe('image')
    expect(copyAfter.w).toBe(240)
    expect(copyAfter.h).toBe(160)
    expect(copyAfter.x).toBeGreaterThanOrEqual(origAfter.x + origAfter.w)
    expect(copyAfter.props).toMatchObject({
      src: asset.href,
      alt: 'Studio reference',
      fit: 'contain',
      matteFrame: true,
    })

    // Live DOM check: both original and duplicate photos decode and paint with naturalWidth > 0.
    await expectPhotoLoaded(page, 'photo-1', { width: 240, height: 160, hash: asset.hash })
    await expectPhotoLoaded(page, copyId, { width: 240, height: 160, hash: asset.hash })

    // Vault persistence check on disk: board JSON carries both image shapes backed by the asset.
    const boardFile = join(t.vault, 'canvases', 'projects', `${board.id}.json`)
    await expect.poll(async () => {
      const saved = JSON.parse(await readFile(boardFile, 'utf8'))
      const images = Object.values(saved.shapes || {}).filter((s) => s.type === 'image')
      return images.length === 2 && images.every((s) => s.props?.src === asset.href)
    }, { timeout: 20_000, message: 'vault board file persists both original and duplicate photos' }).toBe(true)

    // Full page reload: both original and duplicate survive and paint intact from the vault.
    await page.reload()
    await waitForBoardReady(page, 3)
    await expectPhotoLoaded(page, 'photo-1', { width: 240, height: 160, hash: asset.hash })
    await expectPhotoLoaded(page, copyId, { width: 240, height: 160, hash: asset.hash })

    const reloadedShapes = await page.evaluate(() => JSON.parse(JSON.stringify(window.__canvasStore().shapes)))
    expect(reloadedShapes['photo-1'].x).toBe(beforeShapes['photo-1'].x)
    expect(reloadedShapes['photo-1'].y).toBe(beforeShapes['photo-1'].y)
    expect(reloadedShapes[copyId].props.src).toBe(asset.href)
  } finally {
    started?.server?.closeAllConnections?.()
    await started?.close()
    await mock.close()
    await rmTempRoot(t.root)
  }
})
