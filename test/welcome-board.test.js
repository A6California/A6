import { existsSync, readFileSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { readCanvasView } from '../src/storage/store.js'
import { readAsset } from '../src/vault/assets.js'
import { canvasFile } from '../src/lib/paths.js'
import { seedWelcomeBoard, welcomeDocument, WELCOME_ID } from '../src/vault/welcome-board.js'

const temps = []
afterEach(() => {
  while (temps.length) rmSync(temps.pop(), { recursive: true, force: true })
})

function makeEnv() {
  const root = mkdtempSync(join(tmpdir(), 'a6-welcome-tpl-'))
  temps.push(root)
  const vault = join(root, 'vault')
  const appdata = join(root, 'appdata')
  return { vault, ctx: { env: { A6_APPDATA: appdata } } }
}

describe('welcome board template', () => {
  it('excludes hidden board-journal shapes from the template', () => {
    const doc = welcomeDocument()
    const shapes = Object.values(doc.shapes)
    expect(shapes.length).toBeGreaterThan(5)
    expect(shapes.some((s) => s.pageId === 'a6-hidden' || s.meta?.a6Kind === 'board-journal')).toBe(false)
  })

  it('hydrates bundled assets into the vault and seeds the initial camera view', async () => {
    const { vault, ctx } = makeEnv()
    await initVault(vault, ctx)
    await seedWelcomeBoard(vault, ctx)

    const saved = JSON.parse(readFileSync(canvasFile(vault, 'project', WELCOME_ID), 'utf8'))
    const images = Object.values(saved.shapes).filter((s) => s.type === 'image')
    expect(images.length).toBeGreaterThanOrEqual(3)
    for (const img of images) {
      expect(img.props.src).toMatch(/^a6-asset:\/\/[0-9a-f]{64}$/)
      const hash = img.props.src.slice('a6-asset://'.length)
      const asset = await readAsset(vault, hash)
      expect(asset).toBeTruthy()
      expect(existsSync(asset.abs)).toBe(true)
    }

    const view = await readCanvasView(vault, 'project', WELCOME_ID, ctx)
    expect(view?.camera?.z).toBeGreaterThan(0)
    expect(view?.camera?.z).toBeLessThan(1)
  })
})
