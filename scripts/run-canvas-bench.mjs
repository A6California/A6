#!/usr/bin/env node
/**
 * Run the ported native canvas Playwright pack against local /canvas-bench.
 * Does not accept a hosted TEST_URL — Playwright baseURL comes from playwright.config.js.
 */
import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Hosted daily-CORE canvas-bench pack, adapted to local /canvas-bench. */
export const CORE_SPECS = [
  'tests/playwright/canvas-bench.spec.js',
  'tests/playwright/export-fidelity.spec.js',
  'tests/playwright/native-canvas-undo.spec.js',
  'tests/playwright/native-canvas-clipboard.spec.js',
  'tests/playwright/native-canvas-text-paste-deselect.spec.js',
  'tests/playwright/native-canvas-marquee-selection.spec.js',
  'tests/playwright/native-canvas-text-list-style.spec.js',
  'tests/playwright/native-canvas-text-document.spec.js',
  'tests/playwright/native-canvas-toolbar-placement.spec.js',
  'tests/playwright/native-canvas-writing-toolbar-edge.spec.js',
  'tests/playwright/native-line-tool.spec.js',
  'tests/playwright/native-frame-child-zorder.spec.js',
  'tests/playwright/native-connectors.spec.js',
  'tests/playwright/native-canvas-grid.spec.js',
  'tests/playwright/native-canvas-clipboard-no-poison.spec.js',
  'tests/playwright/native-canvas-text-enter-no-flash.spec.js',
  'tests/playwright/native-canvas-text-link-click.spec.js',
  'tests/playwright/native-canvas-double-tap-zoom.spec.js',
  'tests/playwright/native-canvas-nudge.spec.js',
  'tests/playwright/native-canvas-heading-toolbar.spec.js',
  'tests/playwright/native-canvas-list-undo-spacing.spec.js',
  'tests/playwright/native-note-clear-and-blank-lines.spec.js',
  'tests/playwright/native-document-title-drag.spec.js',
  'tests/playwright/native-frame-label-drag.spec.js',
  'tests/playwright/native-squircle.spec.js',
  'tests/playwright/native-primitive-tonal-labels.spec.js',
  'tests/playwright/native-primitive-label-font-size.spec.js',
  'tests/playwright/native-canvas-pixel-eraser.spec.js',
  'tests/playwright/native-canvas-sticky-face-sync.spec.js',
  'tests/playwright/native-note-grid-occupancy.spec.js',
  'tests/playwright/native-note-height-only-growth.spec.js',
  'tests/playwright/native-note-content-fit.spec.js',
  'tests/playwright/native-document-text-follows-width.spec.js',
  'tests/playwright/native-arrows-in-frames.spec.js',
  'tests/playwright/native-canvas-multi-select-contextual-toolbar.spec.js',
  'tests/playwright/native-canvas-primitive-label.spec.js',
  'tests/playwright/native-note-markdown.spec.js',
  'tests/playwright/native-canvas-sticky-richness.spec.js',
  'tests/playwright/native-canvas-mindmap.spec.js',
  'tests/playwright/native-canvas-cluster-hull.spec.js',
  'tests/playwright/native-canvas-pinch-zoom.spec.js',
  'tests/playwright/native-canvas-keyboard-zoom-smoothness.spec.js',
  'tests/playwright/native-canvas-ux-assets.spec.js',
  'tests/playwright/native-canvas-core-idea-import.spec.js',
  'tests/playwright/native-image-crop-commit.spec.js',
  'tests/playwright/native-image-upload-no-flash.spec.js',
  'tests/playwright/native-note-visual-uniformity.spec.js',
  'tests/playwright/native-computed-mermaid.spec.js',
  'tests/playwright/native-canvas-muse-undo.spec.js',
  'tests/playwright/native-canvas-muse-move-batch.spec.js',
]

export function resolveCanvasBenchSpecs({ root: rootDir = root } = {}) {
  return CORE_SPECS.filter(rel => fs.existsSync(path.join(rootDir, rel)))
}

function main() {
  const specs = resolveCanvasBenchSpecs()
  const result = spawnSync(
    'npx',
    ['playwright', 'test', ...specs],
    { cwd: root, stdio: 'inherit', env: process.env },
  )
  process.exit(result.status === null ? 1 : result.status)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
