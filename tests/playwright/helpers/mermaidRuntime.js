/**
 * Computed Mermaid renders load the pinned runtime from jsDelivr inside a
 * sandboxed iframe. In sandboxes without that host, set
 * A6_MERMAID_RUNTIME_FILE to a local copy of mermaid@11.6.0/dist/mermaid.min.js
 * (same bytes, so the SRI hash still matches). CI leaves it unset. Chromium
 * may need --disable-site-isolation-trials so the route sees every sandboxed
 * iframe request.
 */
import { readFile } from 'node:fs/promises'
import { MERMAID_RUNTIME_URL } from '../../../src/canvas-engine/computed/mermaidRenderer.js'

export async function serveMermaidRuntimeLocally(page) {
  const file = process.env.A6_MERMAID_RUNTIME_FILE
  if (!file) return
  const body = await readFile(file)
  await page.route(MERMAID_RUNTIME_URL, (route) => route.fulfill({
    status: 200,
    body,
    headers: {
      'content-type': 'application/javascript; charset=utf-8',
      'access-control-allow-origin': '*',
      'cache-control': 'no-store',
    },
  }))
}
