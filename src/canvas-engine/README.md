# A6 Native Canvas Engine

The product canvas. It lives in `src/canvas-engine/`. There is no tldraw runtime and no engine-switch flag.

## Architecture

```
src/canvas-engine/
  core/           board core (rules and engine, no window), store, history, persistence
  rendering/      grid, shapes, arrows, toolbar, style popover
  shapes/         note, text, image, primitives, arrow, frame, document, portal
  tools/          pointer: select, pan, move, resize, draw
  adapters/       Muse / snapshot adapters
  export/         PNG, SVG, text
  bench/          /canvas-bench fixtures
  NativeCanvasView.jsx
```

## Rendering model

Each shape is a `position: absolute` div inside a CSS transform. The browser composites. React per shape is how TipTap documents and images stay interactive.

## Shortcuts

See [docs/USAGE.md](../../docs/USAGE.md). `/canvas-bench` is the contributor fixture (`npm run test:playwright`).

## Persistence

IndexedDB is write-behind only. The vault file on disk is the source of truth; `a6 serve` saves through `/api/canvas/save`, checked against the board's `contentRev`. See [Board core and write paths](../../docs/ARCHITECTURE.md#board-core-and-write-paths).

## Quality bar

- Viewport culling for 1000+ shapes (`/canvas-bench?stress=1000`)
- Clipboard: system JSON + cross-tab `a6:clipboard-shapes`
- Playwright: `npm run test:playwright`
