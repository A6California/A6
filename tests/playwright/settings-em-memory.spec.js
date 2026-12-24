/**
 * Settings → Em → Memory: a plain list of what Em was asked to remember, with a
 * delete on each one. The same facts `a6 memory ls|rm` and /api/memory use.
 */
import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

// Em's model, memory and capture rows show once Em is connected: answer status and saves as connected, keep the rest real.
async function emConnected(page) {
  const connected = async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), muse: 'ready' } })
  await page.route('**/api/muse/status', connected)
  await page.route('**/api/muse/keys', connected)
}

const seed = (page, content) => page.request
  .post('/api/memory', { data: { kind: 'facts', record: { content, type: 'preference', source: 'explicit_tool' } } })
  .then((r) => r.json())
  .then((body) => body.item.id)
const facts = (page) => page.request.get('/api/memory?kind=facts').then((r) => r.json()).then((body) => body.items)

test('Settings → Em lists what Em remembers and deletes one memory', async ({ page }) => {
  const team = 'Team name is Falcon'
  const answers = 'Prefers short answers, two sentences at most'
  const ids = [await seed(page, team), await seed(page, answers)]
  try {
    await emConnected(page)
    await page.goto('/settings/em')
    const section = page.getByTestId('settings-em-memory')
    await expect(section).toContainText('Memory')
    const items = section.getByTestId('settings-memory-item')
    await expect(items.filter({ hasText: team })).toHaveCount(1)
    await expect(items.filter({ hasText: answers })).toHaveCount(1)
    await section.scrollIntoViewIfNeeded()
    await page.screenshot({ path: proofPath('settings-em-memory.png') })

    await items.filter({ hasText: team }).getByTestId('settings-memory-delete').click()
    await expect(items.filter({ hasText: team })).toHaveCount(0)
    await expect(items.filter({ hasText: answers })).toHaveCount(1)
    expect((await facts(page)).map((fact) => fact.content)).not.toContain(team)
    expect((await facts(page)).map((fact) => fact.content)).toContain(answers)

    // A reload shows the same list: the delete reached the vault, not just the page.
    await page.reload()
    await expect(page.getByTestId('settings-em-memory').getByTestId('settings-memory-item').filter({ hasText: team })).toHaveCount(0)
  } finally {
    for (const id of ids) await page.request.delete(`/api/memory/${encodeURIComponent(id)}`)
  }
})
