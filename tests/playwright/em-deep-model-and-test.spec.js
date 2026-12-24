import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

// Em's model, memory and capture rows show once Em is connected: answer status and saves as connected, keep the rest real.
async function emConnected(page) {
  const connected = async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), muse: 'ready' } })
  await page.route('**/api/muse/status', connected)
  await page.route('**/api/muse/keys', connected)
}

async function openEmSettings(page) {
  await page.goto('/home')
  await page.getByTestId('settings-toggle').waitFor({ state: 'visible' })
  await page.getByTestId('settings-toggle').click()
  await page.getByTestId('settings-modal').waitFor({ state: 'visible' })
  await page.getByTestId('settings-nav-em').click()
  await expect(page.getByRole('heading', { name: 'Em', level: 2 })).toBeVisible()
}

test.describe('Deep / high-effort model, Test probe, and trace display', () => {
  test('saves the Deep / high-effort model in Settings and runs the inline Test probe', async ({ page }) => {
    await emConnected(page)
    await openEmSettings(page)

    const deepSelect = page.getByTestId('em-deep-model')
    await expect(deepSelect).toBeVisible()
    await deepSelect.selectOption('google/gemini-3.8-flash')
    await expect(page.getByTestId('em-deep-model-using')).toHaveText('Using google/gemini-3.8-flash.')

    let status = await page.request.get('/api/muse/status').then((r) => r.json())
    expect(status.deepModel).toBe('google/gemini-3.8-flash')

    // Stub status as ready with an OpenAI key + Sol deep model, and stub /api/muse/test so we test the UI flow cleanly.
    await page.route('**/api/muse/status', (route) => route.fulfill({
      json: {
        muse: 'ready',
        provider: 'openai',
        providerChoice: 'openai',
        providers: { chatgpt: false, openai: true, openrouter: false, local: false },
        hasOpenAi: true,
        openAiModels: ['gpt-6.1-terra', 'gpt-6.2-sol'],
        chatGpt: { signedIn: false, email: '', problem: '', models: [] },
        hasOpenRouter: false,
        hasBaseUrl: false,
        baseUrl: '',
        conversationModel: '',
        deepModel: 'gpt-6.2-sol',
        visionModel: '',
        resolvedConversationModel: 'gpt-6.1-terra',
        resolvedDeepModel: 'gpt-6.2-sol',
        resolvedVisionModel: 'gpt-6.1-terra',
      },
    }))
    await page.route('**/api/muse/test', (route) => route.fulfill({
      json: {
        ok: true,
        provider: 'openai',
        checks: [
          { role: 'conversation', model: 'gpt-6.1-terra', effort: 'low', ok: true, ms: 410 },
          { role: 'deep', model: 'gpt-6.2-sol', effort: 'high', ok: true, ms: 820 },
        ],
      },
    }))

    await openEmSettings(page)
    await expect(page.getByTestId('em-deep-model-using')).toHaveText('Using gpt-6.2-sol.')
    const testBtn = page.getByTestId('em-test-models')
    await expect(testBtn).toBeEnabled()
    await testBtn.click()
    await expect(page.getByTestId('em-test-result')).toContainText('Connected · gpt-6.1-terra low (410 ms) · Deep: gpt-6.2-sol high (820 ms)')

    await page.getByTestId('em-test-result').scrollIntoViewIfNeeded()
    await page.getByTestId('settings-modal').screenshot({ path: proofPath('settings-em-deep-model-test.png') })

    // Clean up persisted deepModel in the test vault.
    await page.unroute('**/api/muse/status')
    await page.request.post('/api/muse/keys', { data: { deepModel: '' } })
    status = await page.request.get('/api/muse/status').then((r) => r.json())
    expect(status.deepModel).toBe('')
  })

  test('shows model and effort in Em traces, highlighting #high turns and staying quiet on Auto', async ({ page }) => {
    await page.route('**/api/muse/status', (route) => route.fulfill({
      json: {
        muse: 'ready',
        provider: 'openai',
        providerChoice: 'openai',
        providers: { chatgpt: false, openai: true, openrouter: false, local: false },
        hasOpenAi: true,
        openAiModels: ['gpt-6.1-terra', 'gpt-6.2-sol'],
        chatGpt: { signedIn: false, email: '', problem: '', models: [] },
        hasOpenRouter: false,
        hasBaseUrl: false,
        baseUrl: '',
        conversationModel: '',
        deepModel: 'gpt-6.2-sol',
        visionModel: '',
        resolvedConversationModel: 'gpt-6.1-terra',
        resolvedDeepModel: 'gpt-6.2-sol',
        resolvedVisionModel: 'gpt-6.1-terra',
      },
    }))

    let call = 0
    await page.route('**/api/muse/v2', (route) => {
      call += 1
      const events = call === 1
        ? [
          { type: 'thinking', text: 'Reading the board' },
          { type: 'content', content: 'Here is a deeper synthesis of the three options.' },
          { type: 'done', toolsUsed: [], conversationPersisted: false, model: 'gpt-6.2-sol', effort: 'high', effortOverride: 'high' },
        ]
        : [
          { type: 'thinking', text: 'Reading the board' },
          { type: 'content', content: 'Renamed that note.' },
          { type: 'done', toolsUsed: [], conversationPersisted: false, model: 'gpt-6.1-terra', effort: 'low' },
        ]
      const body = `${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')}data: [DONE]\n\n`
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body })
    })

    await page.goto('/home')
    await page.locator('.nce-root[data-canvas-ready="true"]').waitFor({ state: 'visible' })
    await page.getByTestId('em-toggle').click()
    const input = page.getByTestId('em-input')
    await expect(input).toBeEnabled()

    // 1. #high turn shows compact model + high badge on the collapsed trace, and full metadata when expanded.
    await input.fill('compare these options #high')
    await input.press('Enter')
    const firstMsg = page.getByTestId('em-message-assistant').first()
    await expect(firstMsg).toContainText('Here is a deeper synthesis')
    await expect(firstMsg.getByTestId('em-trace-model-badge')).toHaveText('gpt-6.2-sol · high')
    await firstMsg.getByTestId('em-trace-toggle').click()
    await expect(firstMsg.getByTestId('em-trace-model')).toHaveText('gpt-6.2-sol · high effort (#high)')

    // 2. Next turn (Auto, no #high) stays quiet when collapsed, and shows everyday model + low effort when expanded.
    await input.fill('rename the first note')
    await input.press('Enter')
    const secondMsg = page.getByTestId('em-message-assistant').nth(1)
    await expect(secondMsg).toContainText('Renamed that note.')
    await expect(secondMsg.getByTestId('em-trace-model-badge')).toHaveCount(0)
    await secondMsg.getByTestId('em-trace-toggle').click()
    await expect(secondMsg.getByTestId('em-trace-model')).toHaveText('gpt-6.1-terra · low effort')

    await page.locator('aside').screenshot({ path: proofPath('em-trace-high-effort.png') })
  })
})
