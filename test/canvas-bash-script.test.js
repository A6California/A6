import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveCanvas } from '../src/storage/store.js'
import { canvasBashSchema, createCanvasBashSession } from '../src/runtime/canvas-bash.js'
import { WORK_MAX_FILES, boardJson, compactShape, computedSourceFile, computedSourceFiles, stagedChanges } from '../src/runtime/canvas-bash-script.js'
import { EM_PROFILES, toolsForProfile } from '../src/runtime/em-profiles.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const clean = []
afterEach(async () => {
  while (clean.length) await clean.pop()()
})

async function session({ scriptPower = true } = {}) {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  await saveCanvas(t.vault, {
    kind: 'project', id: 'ops', title: 'Ops',
    snapshot: { shapes: {
      a: { id: 'a', type: 'note', x: 0, y: 0, w: 240, h: 240, props: { content: '- [ ] Call the venue\n- [x] Book flights', color: '#F5CA49' } },
    } },
  }, t.ctx)
  const state = {
    shapes: {
      y1: { id: 'y1', type: 'note', x: 0, y: 0, w: 240, h: 240, props: { content: 'Plan', color: '#F5CA49' } },
      y2: { id: 'y2', type: 'note', x: 300, y: 0, w: 240, h: 240, props: { content: 'Ship', color: '#F5CA49' } },
      ar: { id: 'ar', type: 'arrow', x: 0, y: 0, w: 1, h: 1, props: { startBinding: { shapeId: 'y1' }, endBinding: { shapeId: 'y2' } } },
    },
  }
  const s = createCanvasBashSession({ vaultRoot: t.vault, surfaceId: 'home', getStoreState: () => state, title: 'Home', scriptPower })
  return { t, state, s }
}

describe('canvas_bash script power', () => {
  it('reads every board as structured JSON, the open board live, with arrow ends', async () => {
    const { s, state } = await session()
    const r = await s.run({ command: 'jq -c ".shapes[] | select(.type==\\"arrow\\") | [.from,.to]" _json/home.json; jq -r ".title" _json/project-ops.json' })
    expect(r.stdout).toContain('["y1","y2"]')
    expect(r.stdout).toContain('Ops')
    state.shapes.y3 = { id: 'y3', type: 'note', x: 600, y: 0, w: 240, h: 240, props: { content: 'Learn' } }
    const again = await s.run({ command: 'jq ".shapes | length" _json/home.json' })
    expect(again.stdout.trim()).toBe('4')
  })

  it('keeps _work files across calls in one turn, capped', async () => {
    const { s } = await session()
    await s.run({ command: 'mkdir -p _work && echo 42 > _work/n.txt' })
    const r = await s.run({ command: 'cat _work/n.txt' })
    expect(r.stdout.trim()).toBe('42')
    const many = await s.run({ command: `for i in $(seq 1 ${WORK_MAX_FILES + 3}); do echo $i > _work/f$i.txt; done` })
    expect(many.workNote).toMatch(/not kept/)
  })

  it('exposes open.json live at a fixed path and sets $OPEN_BOARD_FILE', async () => {
    const { s, state } = await session()
    const r = await s.run({ command: 'echo "$OPEN_BOARD_FILE"; jq -r ".surfaceId" _json/open.json; jq ".shapes | length" _json/open.json' })
    expect(r.stdout.trim().split('\n')).toEqual(['/canvases/home.md', 'home', '3'])
    expect(r.openBoardJson).toBe('/canvases/_json/open.json')
    delete state.shapes.ar
    const again = await s.run({ command: 'jq ".shapes | length" _json/open.json' })
    expect(again.stdout.trim()).toBe('2')
  })

  it('js-exec can read open.json and stage a change_board call', async () => {
    const { s } = await session()
    const script = `cat > _work/s.js <<'EOF'
const fs = require('fs')
const b = JSON.parse(fs.readFileSync('/canvases/_json/open.json', 'utf8'))
const notes = b.shapes.filter((x) => x.type === 'note')
fs.writeFileSync('/canvases/_work/changes.json', JSON.stringify({ goal: 'Prefix', changes: notes.map((n) => ({ op: 'update', id: n.id, text: 'X ' + n.text })) }))
EOF
js-exec _work/s.js`
    const r = await s.run({ command: script })
    expect(r.staged).toMatch(/canvas_bash_apply/)
    const staged = s.staged()
    expect(staged.args.changes).toEqual([{ op: 'update', id: 'y1', text: 'X Plan' }, { op: 'update', id: 'y2', text: 'X Ship' }])
    s.clearStaged()
    expect(s.staged()).toBeNull()
  })

  it('mounts none of _json or _work when scriptPower is off', async () => {
    const { s } = await session({ scriptPower: false })
    const r = await s.run({ command: 'ls _json 2>&1; cat _json/open.json 2>&1; mkdir -p _work; echo 1 > _work/a; true' })
    expect(r.stdout).toMatch(/No such file|not found/)
    expect(r.openBoardJson).toBeUndefined()
    const after = await s.run({ command: 'cat _work/a 2>&1 || true' })
    expect(after.stdout).toMatch(/No such file/)
    expect(s.staged()).toBeNull()
  })
})

describe('script power helpers', () => {
  it('compacts a shape to the fields Em reads', () => {
    expect(compactShape({ id: 'n', type: 'note', x: 1.4, y: 2, w: 240, h: 240, props: { content: '<p>Hi</p>', color: '#fff' } }))
      .toEqual({ id: 'n', type: 'note', x: 1, y: 2, w: 240, h: 240, color: '#fff', text: 'Hi' })
    expect(JSON.parse(boardJson({ surfaceId: 'home', title: 'Home', shapes: {} }))).toEqual({ surfaceId: 'home', title: 'Home', shapes: [] })
  })

  it('reads a staged call in the change_board schema, and says what is wrong otherwise', () => {
    expect(stagedChanges(null)).toBeNull()
    expect(stagedChanges('{').error).toMatch(/not valid JSON/)
    expect(stagedChanges('{"changes":[]}').error).toMatch(/at least one change/)
    expect(stagedChanges('[{"op":"show","ids":["a"]}]').args.changes).toHaveLength(1)
  })
})

describe('empowered profile enables script power while skills stays the control', () => {
  it('enables scriptPower and structured canvas_bash schemas on empowered only', () => {
    expect(EM_PROFILES.empowered.scriptPower).toBe(true)
    expect(EM_PROFILES.skills.scriptPower).toBeUndefined()
    const empoweredBash = toolsForProfile(EM_PROFILES.empowered, [canvasBashSchema])[0]
    expect(empoweredBash.function.description).toMatch(/\/canvases\/_json\/open\.json/)
    expect(empoweredBash.function.description).toMatch(/\/canvases\/_work\/changes\.json/)
    expect(toolsForProfile(EM_PROFILES.skills, [canvasBashSchema])[0]).toBe(canvasBashSchema)
  })
})

describe('canvas_bash script power over SVG graphics, diagrams and icon stamps', () => {
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#F5CA49"/></svg>'
  const MERMAID = 'flowchart LR\n  A --> B'

  async function svgSession() {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const state = {
      shapes: {
        art: { id: 'art', type: 'computed', x: 0, y: 0, w: 100, h: 100, props: { renderer: 'svg', rendererVersion: '1', source: SVG, lastGoodOutput: SVG } },
        flow: { id: 'flow', type: 'computed', x: 200, y: 0, w: 480, h: 320, props: { source: MERMAID } },
        empty: { id: 'empty', type: 'computed', x: 800, y: 0, w: 480, h: 320, props: { renderer: 'svg', source: '' } },
        star: { id: 'star', type: 'primitive', x: 0, y: 400, w: 80, h: 80, props: { geo: 'icon', icon: 'star', fill: '#C2410C' } },
      },
    }
    const s = createCanvasBashSession({ vaultRoot: t.vault, surfaceId: 'home', getStoreState: () => state, title: 'Home', scriptPower: true })
    return { s, state }
  }

  it('compacts a computed item with its renderer and source file, and a shape with its geo and icon', () => {
    expect(compactShape({ id: 'art', type: 'computed', x: 0, y: 0, w: 100, h: 100, props: { renderer: 'svg', source: SVG } }))
      .toMatchObject({ id: 'art', type: 'computed', renderer: 'svg', sourceFile: '/canvases/_computed/art.svg' })
    expect(compactShape({ id: 'flow', type: 'computed', props: { source: MERMAID } }))
      .toMatchObject({ renderer: 'mermaid', sourceFile: '/canvases/_computed/flow.mmd' })
    const empty = compactShape({ id: 'empty', type: 'computed', props: { renderer: 'svg', source: '' } })
    expect(empty.renderer).toBe('svg')
    expect(empty.sourceFile).toBeUndefined()
    expect(compactShape({ id: 'star', type: 'primitive', props: { geo: 'icon', icon: 'star' } })).toMatchObject({ geo: 'icon', icon: 'star' })
    const note = compactShape({ id: 'n', type: 'note', props: { content: 'Hi', geo: 'icon' } })
    expect(note.geo).toBeUndefined()
    expect(note.renderer).toBeUndefined()
  })

  it('maps each computed source to its own file, and leaves the source out of open.json', () => {
    const files = computedSourceFiles({
      art: { id: 'art', type: 'computed', props: { renderer: 'svg', source: SVG } },
      flow: { id: 'flow', type: 'computed', props: { source: MERMAID } },
      note: { id: 'note', type: 'note', props: { content: 'Hi', source: 'not a diagram' } },
    })
    expect(files).toEqual({ '/canvases/_computed/art.svg': SVG, '/canvases/_computed/flow.mmd': MERMAID })
    const json = boardJson({ surfaceId: 'home', title: 'Home', shapes: { art: { id: 'art', type: 'computed', props: { renderer: 'svg', source: SVG, lastGoodOutput: SVG } } } })
    expect(json).not.toContain('<circle')
  })

  it('keeps every computed source file directly inside /canvases/_computed/, whatever the shape id', () => {
    const file = (id) => computedSourceFile({ id, type: 'computed', props: { renderer: 'svg', source: SVG } })
    expect(file('art-1_v2.final')).toBe('/canvases/_computed/art-1_v2.final.svg')
    for (const id of ['../../vault/secret', 'a/b', '..', '../x', 'a\\b', 'shape:1 two', '']) {
      const path = file(id)
      expect(path.startsWith('/canvases/_computed/')).toBe(true)
      const name = path.slice('/canvases/_computed/'.length)
      expect(name).not.toContain('/')
      expect(name).not.toContain('..')
      expect(name).toMatch(/^[a-zA-Z0-9._-]+\.svg$/)
    }
    expect(file('a/b')).toBe('/canvases/_computed/a_b.svg')
    expect(file('../x')).toBe('/canvases/_computed/__x.svg')
  })

  it('mounts /canvases/_computed/<id>.svg and .mmd, live, for the open board', async () => {
    const { s, state } = await svgSession()
    const r = await s.run({ command: 'ls _computed; cat _computed/art.svg; echo; cat _computed/flow.mmd; echo; jq -r \'.shapes[] | select(.type=="computed") | [.id, .renderer, (.sourceFile // "-")] | @tsv\' _json/open.json' })
    expect(r.stdout).toContain('art.svg')
    expect(r.stdout).toContain('flow.mmd')
    expect(r.stdout).not.toContain('empty.')
    expect(r.stdout).toContain(SVG)
    expect(r.stdout).toContain('A --> B')
    expect(r.stdout).toContain('art\tsvg\t/canvases/_computed/art.svg')
    expect(r.stdout).toContain('flow\tmermaid\t/canvases/_computed/flow.mmd')
    expect(r.stdout).toContain('empty\tsvg\t-')
    state.shapes.art.props.source = SVG.replace('#F5CA49', '#1D4ED8')
    const again = await s.run({ command: 'cat _computed/art.svg' })
    expect(again.stdout).toContain('#1D4ED8')
  })

  it('js-exec reads an SVG through sourceFile, transforms it, and stages the update', async () => {
    const { s } = await svgSession()
    const script = `cat > _work/recolor.js <<'JS'
const fs = require('fs')
const b = JSON.parse(fs.readFileSync('/canvases/_json/open.json', 'utf8'))
const changes = b.shapes.filter((x) => x.renderer === 'svg' && x.sourceFile).map((x) => ({ op: 'update', id: x.id, source: fs.readFileSync(x.sourceFile, 'utf8').replace('#F5CA49', '#1D4ED8') }))
fs.writeFileSync('/canvases/_work/changes.json', JSON.stringify({ goal: 'Recolour', changes }))
JS
js-exec _work/recolor.js`
    const r = await s.run({ command: script })
    expect(r.staged).toMatch(/canvas_bash_apply/)
    expect(s.staged().args.changes).toEqual([{ op: 'update', id: 'art', source: SVG.replace('#F5CA49', '#1D4ED8') }])
  })

  it('the empowered canvas_bash schema names _computed/<id>.svg and type "svg"', () => {
    const empoweredBash = toolsForProfile(EM_PROFILES.empowered, [canvasBashSchema])[0]
    expect(empoweredBash.function.description).toMatch(/\/canvases\/_computed\/<id>\.svg/)
    expect(empoweredBash.function.description).toMatch(/type "svg"/)
  })
})
