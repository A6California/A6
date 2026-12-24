/**
 * Real-browser regression proof for A6-583:
 * When an Em turn applies a board change and then throws mid-turn, the user's
 * message and a clean, honest error notice persist to the vault thread across
 * reload, the panel shows no raw stack trace or internal error text, and the
 * already-applied board change stays intact and removable with one Undo.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from './helpers/ownServer.js'
import { createProjectBoard, loadCanvas } from '../../src/storage/store.js'
import { readTurnJournal } from '../../src/runtime/turn-journal.js'
import { FAILED_TURN_LANDED_NOTICE } from '../../src/runtime/em-turn-finalize.js'
import { vaultPaths } from '../../src/lib/paths.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'

const RAW_INTERNAL_ERROR = 'INTERNAL_BOOM: TypeError: result?.ids is not iterable\n    at listedIds (/Users/dev/a6-local/server/agent-v2/loop.js:285:10)'
const FORBIDDEN_RAW_TOKENS = ['INTERNAL_BOOM', 'TypeError', 'is not iterable', 'listedIds', '/Users/']

function createNoteThenThrowLlm(noteText) {
  let calls = 0
  return async () => {
    calls += 1
    if (calls === 1) {
      return {
        content: '',
        toolCalls: [{
          id: 'create-note-1',
          name: 'change_board',
          arguments: {
            changes: [{ op: 'create', type: 'note', x: 180, y: 180, text: noteText }],
          },
        }],
      }
    }
    return {
      content: '',
      toolCalls: [{
        id: 'boom-2',
        name: 'change_board',
        arguments: {
          get changes() {
            throw new TypeError(RAW_INTERNAL_ERROR)
          },
        },
      }],
    }
  }
}

async function openBoardHarness(page, { title, noteText }) {
  const t = await tempCtx()
  let started = null
  try {
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-or-v1-test-not-real' }, t.ctx)
    const board = await createProjectBoard(t.vault, { title }, t.ctx)
    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: { ...t.env, A6_JEV_PREFLIGHT: '0', A6_NOD: '0', A6_PORT: '' },
      jobRunner: false,
      jevFetch: async () => { throw new Error('offline') },
      llm: createNoteThenThrowLlm(noteText),
    })

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`http://127.0.0.1:${started.port}/project/${board.id}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
    await page.getByTestId('em-toggle').click()
    await expect(page.getByTestId('em-input')).toBeEnabled({ timeout: 15_000 })

    return {
      t,
      started,
      board,
      surfaceId: `project-${board.id}`,
      cleanup: async () => {
        await started?.close()
        await rmTempRoot(t.root)
      },
    }
  } catch (error) {
    await started?.close()
    await rmTempRoot(t.root)
    throw error
  }
}

async function canvasNoteTexts(page) {
  return page.evaluate(() => Object.values(window.__canvasStore?.()?.shapes || {})
    .map((shape) => shape.props?.content || '')
    .filter(Boolean))
}

async function vaultNoteTexts(harness) {
  const loaded = await loadCanvas(harness.t.vault, 'project', harness.board.id, harness.t.ctx)
  return Object.values(loaded?.document?.shapes || {})
    .map((shape) => shape.props?.content || '')
    .filter(Boolean)
}

async function expectNoRawErrorInPanel(page) {
  const text = await page.getByTestId('em-panel').innerText()
  for (const token of FORBIDDEN_RAW_TOKENS) {
    expect(text).not.toContain(token)
  }
}

test('failed Em turn after applying a note persists user message, clean notice, and note across reload', async ({ page }) => {
  test.setTimeout(90_000)
  const harness = await openBoardHarness(page, {
    title: 'Failed turn keeps thread',
    noteText: 'Launch checklist',
  })

  try {
    const prompt = 'Add a Launch checklist note'
    const input = page.getByTestId('em-input')
    await input.fill(prompt)
    await input.press('Enter')

    await expect(page.getByTestId('em-message-assistant')).toHaveCount(1, { timeout: 20_000 })
    await expect(page.getByTestId('em-stop-button')).toHaveCount(0, { timeout: 20_000 })
    await expect(input).toBeEnabled({ timeout: 15_000 })

    await expect(page.getByTestId('em-message-user')).toContainText(prompt)
    await expect(page.getByTestId('em-message-assistant')).toContainText(FAILED_TURN_LANDED_NOTICE)
    await expectNoRawErrorInPanel(page)

    await expect.poll(() => canvasNoteTexts(page), { timeout: 15_000 }).toEqual(['Launch checklist'])
    await expect.poll(() => vaultNoteTexts(harness), { timeout: 15_000 }).toEqual(['Launch checklist'])

    const threadFile = join(vaultPaths(harness.t.vault).threads, `${harness.surfaceId}.jsonl`)
    const threadRaw = await readFile(threadFile, 'utf8')
    expect(threadRaw).toContain(prompt)
    expect(threadRaw).toContain(FAILED_TURN_LANDED_NOTICE)
    for (const token of FORBIDDEN_RAW_TOKENS) {
      expect(threadRaw).not.toContain(token)
    }

    const journal = await readTurnJournal(harness.t.vault, harness.t.ctx)
    expect(journal.at(-1)).toMatchObject({
      ok: false,
      conversationPersisted: true,
    })

    // Clear localStorage thread cache before reload so recovery proves vault persistence.
    await page.evaluate((surfaceId) => {
      localStorage.removeItem(`a6:muse-conversation:${surfaceId}`)
    }, harness.surfaceId)

    await page.reload()
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
    if (!(await page.getByTestId('em-input').isVisible())) {
      await page.getByTestId('em-toggle').click()
    }

    await expect(page.getByTestId('em-message-user')).toContainText(prompt, { timeout: 15_000 })
    await expect(page.getByTestId('em-message-assistant')).toContainText(FAILED_TURN_LANDED_NOTICE, { timeout: 15_000 })
    await expectNoRawErrorInPanel(page)
    await expect.poll(() => canvasNoteTexts(page), { timeout: 15_000 }).toEqual(['Launch checklist'])
    await expect.poll(() => vaultNoteTexts(harness), { timeout: 15_000 }).toEqual(['Launch checklist'])
  } finally {
    await harness.cleanup()
  }
})

test('already-applied note from a failed Em turn is removable with one Undo', async ({ page }) => {
  test.setTimeout(90_000)
  const harness = await openBoardHarness(page, {
    title: 'Failed turn undo check',
    noteText: 'Undoable draft',
  })

  try {
    const prompt = 'Add an Undoable draft note'
    const input = page.getByTestId('em-input')
    await input.fill(prompt)
    await input.press('Enter')

    await expect(page.getByTestId('em-message-assistant')).toHaveCount(1, { timeout: 20_000 })
    await expect(page.getByTestId('em-stop-button')).toHaveCount(0, { timeout: 20_000 })
    await expect(input).toBeEnabled({ timeout: 15_000 })
    await expect(page.getByTestId('em-message-assistant')).toContainText(FAILED_TURN_LANDED_NOTICE)
    await expectNoRawErrorInPanel(page)

    await expect.poll(() => canvasNoteTexts(page), { timeout: 15_000 }).toEqual(['Undoable draft'])

    // One Undo removes the note applied before the failure.
    await input.focus()
    await page.keyboard.press('Control+Z')
    await expect.poll(() => canvasNoteTexts(page), { timeout: 15_000 }).toEqual([])
    await expect.poll(() => vaultNoteTexts(harness), { timeout: 15_000 }).toEqual([])
  } finally {
    await harness.cleanup()
  }
})
