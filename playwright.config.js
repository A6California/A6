import { defineConfig } from '@playwright/test'

// Keep automated browser tests off the desktop app's default port (7340).
const PORT = Number(process.env.A6_PORT || 7390)
const HOST = process.env.A6_HOST || '127.0.0.1'
// Parallel runs (several agents) pass their own vault so they never share data.
const VAULT = process.env.A6_TEST_VAULT || './tmp-vault'
const APPDATA = process.env.A6_TEST_APPDATA || './tmp-appdata'
// Notes dictation runs on a fake speech engine unless a run asks for the real one (A6_DICTATION_ENGINE=parakeet).
const DICTATION_ENGINE = process.env.A6_DICTATION_ENGINE || 'fake'

export default defineConfig({
  testDir: 'tests/playwright',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: `http://${HOST}:${PORT}`,
    browserName: 'chromium',
    viewport: { width: 1280, height: 800 },
    // A failing spec leaves a picture of the page in test-results/, which CI keeps.
    screenshot: 'only-on-failure',
    // A retried CI test captures a trace so intermittent flakes can be diagnosed.
    trace: process.env.CI ? 'on-first-retry' : 'off',
  },
  webServer: {
    command: `env -u OPENROUTER_API_KEY -u A6_OPENROUTER_API_KEY -u A6_BASE_URL -u A6_LANGSMITH_API_KEY -u A6_BETA_TESTER A6_HOST=${HOST} A6_PORT=${PORT} A6_VAULT=${VAULT} A6_APPDATA=${APPDATA} A6_NO_BROWSER=1 node bin/a6.js init ${VAULT} && env -u OPENROUTER_API_KEY -u A6_OPENROUTER_API_KEY -u A6_BASE_URL -u A6_LANGSMITH_API_KEY -u A6_BETA_TESTER A6_HOST=${HOST} A6_PORT=${PORT} A6_VAULT=${VAULT} A6_APPDATA=${APPDATA} A6_NO_BROWSER=1 A6_DICTATION_ENGINE=${DICTATION_ENGINE} node bin/a6.js serve --vault ${VAULT}`,
    url: `http://${HOST}:${PORT}/health`,
    // An occupied port may belong to a founder's live vault. Fail closed instead
    // of silently running tests against that process and mutating its data.
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
