/**
 * Settings → Editions: monochrome weekly rhythm strip, scheduled + on-demand
 * editions, board destinations, collapsed earlier schedules, and vault pause persistence.
 */
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { saveEdition, normalizeEdition } from '../../src/vault/editions.js'
import { readVaultSchedules, writeVaultSchedules } from '../../src/vault/schedules.js'
import { proofPath } from './helpers/proof.js'

test('Settings → Editions renders monochrome weekly rhythm, scheduled & on-demand rows, and toggles cleanly', async ({ page }) => {
  const health = await page.request.get('/health').then((r) => r.json())
  const vaultRoot = health.vault
  expect(vaultRoot).toBeTruthy()

  const prevSchedules = await readVaultSchedules(vaultRoot).catch(() => null)
  const createdFiles = []
  const projectFile = join(vaultRoot, 'canvases', 'projects', 'pw-research-papers.json')
  await mkdir(join(vaultRoot, 'canvases', 'projects'), { recursive: true })
  await writeFile(projectFile, JSON.stringify({ title: 'Research Papers', shapes: {} }))
  createdFiles.push(projectFile)

  const fixtures = [
    normalizeEdition({
      id: 'pw-hci-design-papers',
      name: 'HCI + Design papers',
      intent: 'One HCI or design paper from the last 7 days — thesis headline, two prose paragraphs, clean link.',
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
          example: { title: 'HCI + Design papers', headings: ['Thesis'], wordCount: 162 },
        }],
      },
    }),
    normalizeEdition({
      id: 'pw-studio-morning',
      name: 'Studio Morning',
      intent: 'Carry-over from yesterday, one Monocle reference, and three blank stickies waiting for priorities.',
      enabled: true,
      schedule: {
        type: 'weekdays',
        time: '07:00',
        timezone: 'America/Los_Angeles',
        daysOfWeek: [1, 2, 3, 4, 5],
        cron: '0 7 * * 1,2,3,4,5',
        human: 'Weekdays at 07:00 America/Los_Angeles',
      },
      specimen: {
        bounds: { w: 720, h: 560 },
        shapes: [
          { slotId: 's1', role: 'rewrite', type: 'document', dx: 0, dy: 0, w: 460, h: 560, props: { background: '#FBF1EE' } },
          { slotId: 's2', role: 'keep', type: 'sticky', dx: 490, dy: 0, w: 220, h: 170, props: { background: '#F5F3F1' } },
          { slotId: 's3', role: 'keep', type: 'sticky', dx: 490, dy: 195, w: 220, h: 170, props: { background: '#FEF9C3' } },
          { slotId: 's4', role: 'keep', type: 'sticky', dx: 490, dy: 390, w: 220, h: 170, props: { background: '#EEF4EF' } },
        ],
      },
    }),
    normalizeEdition({
      id: 'pw-weekly-review',
      name: 'Weekly Review',
      intent: 'What moved across your boards this week on the left, open threads and one thing to cut on the right.',
      enabled: false,
      schedule: {
        type: 'weekly',
        time: '16:00',
        timezone: 'America/Los_Angeles',
        daysOfWeek: [5],
        cron: '0 16 * * 5',
        human: 'Fridays at 16:00 America/Los_Angeles',
      },
      destination: { kind: 'board', boardId: 'project-pw-research-papers' },
      specimen: {
        bounds: { w: 900, h: 620 },
        shapes: [
          { slotId: 's1', role: 'rewrite', type: 'document', dx: 0, dy: 0, w: 430, h: 620, props: { background: '#FBF8F4' } },
          { slotId: 's2', role: 'rewrite', type: 'document', dx: 470, dy: 0, w: 430, h: 620, props: { background: '#F6F2EA' } },
        ],
      },
    }),
    normalizeEdition({
      id: 'pw-research-card',
      name: 'Research Paper Card',
      intent: 'Distill a link or topic into one compact card: claim, method, why it matters, and source URL.',
      enabled: true,
      schedule: null,
      destination: { kind: 'board', boardId: 'project-pw-research-papers' },
      specimen: {
        bounds: { w: 480, h: 420 },
        shapes: [{ slotId: 's1', role: 'rewrite', type: 'document', dx: 0, dy: 0, w: 480, h: 420, props: { background: '#F8F7F4' } }],
      },
    }),
  ]

  for (const item of fixtures) {
    await saveEdition(vaultRoot, item)
    createdFiles.push(join(vaultRoot, 'editions', `${item.id}.json`))
  }

  await writeVaultSchedules(vaultRoot, {
    enrollments: [{
      userRecipeId: 'user-relevant-arxiv-pw',
      enabled: false,
      schedule: '0 6 * * *',
      timezone: 'America/Los_Angeles',
    }],
    userRecipes: [{
      id: 'user-relevant-arxiv-pw',
      recipeConfig: {
        id: 'user-relevant-arxiv-pw',
        name: 'Relevant arXiv papers',
        intent: 'Find at most five arXiv papers posted in the last five days on AI agents and design tools.',
      },
    }],
  })

  try {
    await page.request.post('/api/muse/keys', { data: { editions: true } })
    await page.goto('/settings/editions')
    const root = page.getByTestId('settings-editions')
    await expect(root).toBeVisible()

    // Monochrome weekly rhythm strip is visible with scheduled time chips
    const rhythm = root.getByTestId('settings-editions-rhythm')
    await expect(rhythm).toBeVisible()
    await expect(rhythm).toContainText('05:00')
    await expect(rhythm).toContainText('07:00')
    await expect(rhythm).toContainText('16:00')

    // Scheduled rows + on-demand row + destination badges
    const hciRow = root.getByTestId('settings-edition-item').filter({ hasText: 'HCI + Design papers' })
    await expect(hciRow).toHaveCount(1)
    await expect(hciRow.getByTestId('settings-edition-intent')).toContainText('thesis headline')
    await expect(hciRow.getByTestId('settings-edition-destination')).toHaveText('Daily board')

    const onDemand = root.getByTestId('settings-editions-ondemand')
    await expect(onDemand).toContainText('Research Paper Card')
    await expect(onDemand.getByTestId('settings-edition-destination')).toHaveText('→ Research Papers')

    // Earlier schedules start collapsed in a single quiet bar
    const legacy = root.getByTestId('settings-editions-legacy')
    await expect(legacy).toContainText('1 earlier schedule · Relevant arXiv papers (Paused)')
    await expect(legacy.getByTestId('settings-legacy-schedule-item')).toHaveCount(0)

    await page.screenshot({ path: proofPath('settings-editions.png') })

    // Expanding earlier schedules reveals the legacy toggle & remove controls
    await legacy.getByTestId('settings-legacy-expand').click()
    await expect(legacy.getByTestId('settings-legacy-schedule-item')).toHaveCount(1)

    // Pause HCI + Design papers via the switch and verify persistence across re-open
    await hciRow.getByTestId('settings-edition-toggle').click()
    await expect(hciRow).toContainText('Paused')

    await page.goto('/settings/editions')
    const reloadedRow = page.getByTestId('settings-editions').getByTestId('settings-edition-item').filter({ hasText: 'HCI + Design papers' })
    await expect(reloadedRow).toContainText('Paused')
  } finally {
    await page.request.post('/api/muse/keys', { data: { editions: false } }).catch(() => {})
    for (const file of createdFiles) await rm(file, { force: true }).catch(() => {})
    if (prevSchedules?.exists) {
      await writeVaultSchedules(vaultRoot, prevSchedules).catch(() => {})
    } else {
      await rm(join(vaultRoot, '.a6', 'schedules.json'), { force: true }).catch(() => {})
    }
  }
})
