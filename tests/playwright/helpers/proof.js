import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Where proof screenshots land.
 *
 * Default: `test-results/proof/` (gitignored), so a plain `npm run test:playwright`
 * never dirties the tree. Set A6_PROOF_DIR to write somewhere else, e.g.
 *
 *   A6_PROOF_DIR=docs/proof npm run test:playwright -- tests/playwright/canvas-comments.spec.js
 *
 * to refresh the committed proof images for a PR.
 */
export const PROOF_DIR = process.env.A6_PROOF_DIR || 'test-results/proof'

export function proofPath(name) {
  mkdirSync(PROOF_DIR, { recursive: true })
  return join(PROOF_DIR, name)
}
