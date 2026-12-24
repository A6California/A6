import { describe, expect, it } from 'vitest'
import { CORE_TOOLS } from '../server/agent-v2/tools/index.js'
import { listMcpTools, MCP_CANVAS_TOOLS } from '../src/runtime/mcp.js'
import {
  listMcpPolicyVersions,
  loadMcpPolicy,
  MCP_POLICY_DEFAULT,
  MCP_POLICY_NONE,
  resolveMcpPolicyVersion,
} from '../src/runtime/mcp-policy.js'

const MCP_ONLY = ['list_boards', 'see_board', 'read_guide']
// Em tools an outside agent does not get. A guide that tells the agent to use
// one of these sends it to a tool it cannot call.
const EM_ONLY = CORE_TOOLS.map((t) => t.function.name).filter((n) => !MCP_CANVAS_TOOLS.includes(n))
const toolMentions = (text) => [...text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1])

describe('MCP agent policy', () => {
  it('has the default version on disk, and it loads', () => {
    expect(listMcpPolicyVersions()).toContain(MCP_POLICY_DEFAULT)
    const policy = loadMcpPolicy(MCP_POLICY_DEFAULT)
    expect(policy.instructions.split('\n')[0]).toBe(`A6 agent policy ${MCP_POLICY_DEFAULT}`)
    expect(Object.keys(policy.guides).length).toBeGreaterThan(0)
  })

  it('teaches follow-up turns by name and drops the silent-colour line (A6-585)', () => {
    const policy = loadMcpPolicy('v1.8')
    expect(policy.instructions).toContain('## Follow-up turns: edit by name')
    expect(policy.instructions).toContain('On a follow-up to something you built, skip this read')
    expect(policy.instructions).toContain('- **Several changes, one call, one undo.** `change_board` with `changes`')
    expect(policy.instructions).toContain('`replace: "<page name or id>"`')
    expect(policy.instructions).not.toContain('still reports success')
    expect(policy.guides.organize).toContain('Several changes go in one call, as one undo.')
    expect(policy.guides['flows-and-maps']).toContain('`change_board` `update` on the node ids with `color`, one call and one undo')
  })

  it('reads the edit result instead of looking again (A6-586)', () => {
    const policy = loadMcpPolicy('v1.8')
    expect(policy.instructions).toContain('Do not call `observe_canvas` or `see_board` just to check placement')
    expect(policy.instructions).toContain('when `result` says `unavailable`')
    expect(policy.instructions).toContain('The loop: edit by name, read the receipt\'s `result`, then stop')
    expect(policy.instructions).toContain('With `"solved"`, text heights are estimates until the window redraws')
    expect(policy.instructions).toContain('only when a receipt is not `confirmed`')
    expect(policy.instructions).not.toContain('4. Check, then fix only what is wrong.')
    expect(policy.guides['flows-and-maps']).not.toContain('Check it once with `see_board`')
    expect(policy.guides['flows-and-maps']).toContain('Use `see_board` only to judge how it looks')
  })

  it('makes the journey map a recipe (A6-587)', () => {
    const policy = loadMcpPolicy('v1.8')
    expect(policy.instructions.split('\n')[0]).toBe('A6 agent policy v1.8')
    const head = policy.instructions.split('## Loop')[0]
    // Recipes first names journey and its inputs.
    expect(head).toContain('or a journey map (a customer or user journey: stages × lanes such as Does, Feels, Pain point), build it with one `change_board` change')
    expect(head).toContain('- `journey`: `title`, `subtitle?`, `lanes`')
    for (const key of ['`stages`', '`cells`', '`focus?`', '`tag?`', '`opportunities?`', '`laneColors?`']) expect(head).toContain(key)
    expect(head).toContain('so a list you change (`steps`, `items`, `screens`, `stages`) goes in whole')
    // The no-fit paragraph no longer sends a journey map to composeLayout.
    expect(head).toContain("When it doesn't (a comparison of products, a retro, another board of things side by side), don't bend the content into a recipe")
    expect(head).toContain('A comparison and a retro with named columns are boards of things side by side, so they compose.')
    expect(head).not.toContain('(a journey map, a comparison')
    expect(head).not.toContain('A journey map (stages × rows)')
    const section = (text, name) => text.split(`## ${name}`)[1].split('\n## ')[0]
    // The emphasis role works on any shape's fill, line or text colour (A6-589), not only composeLayout boxes.
    const colours = section(policy.instructions, 'Colours and roles by name')
    expect(colours).toContain('or the `emphasis` role on any shape you build: its fill, line or text colour (`fill`, `stroke`, `textColor`). A6 draws it in its one emphasis colour and keeps text on it readable.')
    expect(colours).not.toContain('`fill: "emphasis"` on a `composeLayout` box')
    expect(head).toContain('a flow, meaning steps joined by arrows, goes to `mind_map`; sorting loose notes into groups you have to find goes to `stageArtifacts`')
    // The recipes guide carries journey's shape and a T11-like example.
    const guide = policy.guides.recipes
    expect(guide).toContain('| `journey` |')
    expect(guide).toContain('stages: [{ label, cells: { <lane>: text } | [text per lane], focus?, tag? }]')
    expect(guide).toContain('opportunities?: { <stage label>: text }, laneColors?: { <lane>: "<colour word>" }')
    expect(guide).toContain('"recipe": "journey"')
    for (const stage of ['"Discover"', '"Reorder"']) expect(guide).toContain(stage)
    expect(guide).toContain('"label": "First box", "focus": true, "tag": "Biggest drop-off"')
    expect(guide).toContain('"opportunities": { "First box":')
    const example = JSON.parse(guide.split('A journey map, one change:\n\n```json\n')[1].split('\n```')[0])
    expect(example.inputs.lanes).toEqual(['Does', 'Feels', 'Pain point'])
    expect(example.inputs.stages.map((s) => s.label)[0]).toBe('Discover')
    expect(example.inputs.stages.filter((s) => s.focus)).toHaveLength(1)
    // The timeline, matrix and screens shapes stay.
    expect(guide).toContain('steps: [{ label, date?, items: [text | { text, tag }], emphasis? }]')
    expect(guide).toContain('items: [{ text, x: "low" | "high", y: "low" | "high" }]')
  })

  it('v1.8 is the default and sends changes through change_board, the tool Em uses (Em trim, step 1)', () => {
    expect(MCP_POLICY_DEFAULT).toBe('v1.8')
    const policy = loadMcpPolicy('v1.8')
    expect(policy.instructions.split('\n')[0]).toBe('A6 agent policy v1.8')
    const section = (text, name) => text.split(`## ${name}`)[1].split('\n## ')[0]
    const change = section(policy.instructions, 'Change the board with `change_board`')
    expect(change).toContain('the changes land together or not at all, as one undo')
    expect(change).toContain('Names work wherever an id goes: `id`, `ids`, `from`, `to`, `beside`, `anchor` and `into`')
    expect(change).toContain('Removing 3 or more of the person\'s items shows them an Apply card')
    expect(change).toContain('`change_board` does not build a timeline, a flow or a tray')
    // The table sends edits, tidies, moves, deletes, arrows and loose items to change_board.
    for (const row of ['| Tidy, align or grid items that already exist | `change_board`', '| Move a group of items together | `change_board`', '| Restyle or rewrite several items | `change_board`', '| Remove items | `change_board`', '| Connect two items that already exist (not a map) | `change_board`', '| One or two new items | `change_board`']) {
      expect(policy.instructions).toContain(row)
    }
    expect(section(policy.instructions, 'Follow-up turns: edit by name (A6-585)')).not.toMatch(/`update_shape`|`create_shape`|`connect_shapes`/)
    expect(policy.guides.organize).toContain('{ op: "arrange", ids, layout:')
    expect(policy.guides.organize).not.toContain('update_shape')
    // v1.8: the four older item tools and place are named nowhere, in the playbook or in a guide.
    for (const [name, text] of [['playbook', policy.instructions], ...Object.entries(policy.guides)]) {
      expect(text, name).not.toMatch(/`(create_shape|update_shape|delete_shapes|connect_shapes|place)`/)
    }
    expect(policy.guides.connectors).toContain('To move an end to another item, delete the arrow and connect again in the same call')
    expect(policy.guides.connectors).toContain('{ op: "connect", from:')
    expect(policy.guides.recipes).toContain('edit by name with one `change_board` call')
  })

  it('builds recipes with a change_board compose change (Em trim, step 3)', () => {
    const policy = loadMcpPolicy('v1.8')
    const section = (text, name) => text.split(`## ${name}`)[1].split('\n## ')[0]
    const recipes = section(policy.instructions, 'Recipes first (A6-587)')
    expect(recipes).toContain('build it with one `change_board` change `{ op: "compose", recipe, inputs }`')
    expect(recipes).toContain('or compose it again with `replace: "<board name or id>"`')
    expect(recipes).not.toContain('`execute_canvas_program` step')
    expect(policy.instructions).toContain('| A timeline, a 2×2 or matrix, mobile screens or a wireframe flow, a customer or user journey map | One `change_board` change `{ op: "compose" }`')
    const guide = policy.guides.recipes
    expect(guide).toContain('One `change_board` change: `{ "op": "compose", "recipe": "<id>"')
    expect(guide).toContain('- A change to the content: compose it again with `replace:')
    const example = JSON.parse(guide.split('## Example\n\n```json\n')[1].split('\n```')[0])
    expect(example.changes[0]).toMatchObject({ op: 'compose', recipe: 'timeline' })
    const journey = JSON.parse(guide.split('A journey map, one change:\n\n```json\n')[1].split('\n```')[0])
    expect(journey).toMatchObject({ op: 'compose', recipe: 'journey' })
    expect(guide).not.toMatch(/"op": "composeRecipe"/)
  })

  it('gives no hex in its examples', () => {
    const policy = loadMcpPolicy('v1.8')
    const HEX = /#[0-9a-fA-F]{6}\b/
    for (const [name, text] of [['playbook', policy.instructions], ...Object.entries(policy.guides)]) {
      expect(text, `v1.8 ${name}`).not.toMatch(HEX)
    }
  })

  it('puts recipes first, colours by name, the person\'s style (A6-587)', () => {
    const policy = loadMcpPolicy('v1.8')
    const head = policy.instructions.split('## Loop')[0]
    // Recipes first, near the top: before the loop.
    expect(head).toContain('## Recipes first')
    // Recipes are the floor, not the ceiling: no-fit asks are composed, not forced into a recipe.
    expect(head).toContain("When it doesn't (a comparison of products, a retro, another board of things side by side), don't bend the content into a recipe")
    // Flows and sorting keep their own tools.
    expect(head).toContain('a flow, meaning steps joined by arrows, goes to `mind_map`; sorting loose notes into groups you have to find goes to `stageArtifacts`')
    expect(head).toContain('A comparison and a retro with named columns are boards of things side by side, so they compose.')
    expect(head).toContain('using a `multiples` box for any set of things to compare')
    expect(head).toContain('{ op: "compose", recipe, inputs }')
    for (const id of ['`timeline`', '`matrix`', '`screens`']) expect(head).toContain(id)
    expect(head).toContain('`read_guide` `recipes`')
    expect(head).toContain('`replace: "<board name or id>"` and only the inputs that change')
    expect(head).toContain('so a list you change (`steps`, `items`, `screens`, `stages`) goes in whole')
    // Colours and roles by name.
    expect(head).toContain('## Colours and roles by name')
    expect(head).toContain('Use hex only when the person gives one.')
    expect(head).toContain('`emphasis: true`')
    // The person's look wins, in style, across replace, even at low contrast.
    expect(head).toContain('## The person\'s look wins')
    for (const key of ['`emphasis`', '`palette`', '`font`', '`fills`', '`density`', '`type`']) expect(head).toContain(key)
    expect(head).toContain('it stays on every `replace`')
    expect(head).toContain('Pass that warning on to the person once')
    expect(policy.instructions).toContain('| A timeline, a 2×2 or matrix, mobile screens')
    // The v1.4 edit-result loop stays.
    expect(policy.instructions).toContain('The loop: edit by name, read the receipt\'s `result`, then stop')
    expect(policy.instructions).toContain('Do not call `observe_canvas` or `see_board` just to check placement')
    expect(policy.instructions).toContain('when `result` says `unavailable`')
    // The recipes guide carries the exact input shapes.
    const guide = policy.guides.recipes
    expect(guide).toContain('steps: [{ label, date?, items: [text | { text, tag }], emphasis? }]')
    expect(guide).toContain('items: [{ text, x: "low" | "high", y: "low" | "high" }]')
    expect(guide).toContain('{ field, hint?, secure? } | { button, primary?, to? } | { link, to? }')
  })

  it('gives no hex in its examples: colours are words, hex only from the person', () => {
    const policy = loadMcpPolicy('v1.8')
    const HEX = /#[0-9a-fA-F]{6}\b/
    for (const [name, text] of [['playbook', policy.instructions], ...Object.entries(policy.guides)]) {
      expect(text, `v1.8 ${name}`).not.toMatch(HEX)
    }
    expect(policy.guides['flows-and-maps']).toContain('"fill": "green"')
    expect(policy.guides['groups-and-trays']).toContain('"color": "blue"')
  })

  for (const version of listMcpPolicyVersions()) {
    describe(version, () => {
      const policy = loadMcpPolicy(version)

      it('names itself on the first line', () => {
        expect(policy.instructions.split('\n')[0]).toBe(`A6 agent policy ${version}`)
      })

      it('has every guide the playbook points to', () => {
        const named = [...policy.instructions.matchAll(/read_guide`? `([a-z-]+)`/g)].map((m) => m[1])
        expect(named.length).toBeGreaterThan(0)
        for (const name of named) expect(Object.keys(policy.guides)).toContain(name)
      })

      it('never tells the agent to use a tool it does not have', () => {
        const texts = [policy.instructions, ...Object.values(policy.guides)]
        const named = texts.flatMap(toolMentions)
        const missing = named.filter((tool) => EM_ONLY.includes(tool) && !MCP_ONLY.includes(tool))
        expect(missing, `policy ${version} names tools MCP does not offer`).toEqual([])
      })
    })
  }

  it('picks the version from A6_MCP_POLICY, and falls back for an unknown one', () => {
    expect(resolveMcpPolicyVersion({})).toBe(MCP_POLICY_DEFAULT)
    expect(resolveMcpPolicyVersion({ A6_MCP_POLICY: 'v1.8' })).toBe('v1.8')
    expect(resolveMcpPolicyVersion({ A6_MCP_POLICY: 'none' })).toBe(MCP_POLICY_NONE)
    expect(resolveMcpPolicyVersion({ A6_MCP_POLICY: 'v9.9' })).toBe(MCP_POLICY_DEFAULT)
    expect(resolveMcpPolicyVersion({ A6_MCP_POLICY: '../etc' })).toBe(MCP_POLICY_DEFAULT)
  })

  it('offers read_guide only when the policy has guides', async () => {
    const withGuides = (await listMcpTools(loadMcpPolicy(MCP_POLICY_DEFAULT))).map((t) => t.name)
    expect(withGuides).toContain('read_guide')
    const baseline = (await listMcpTools(loadMcpPolicy(MCP_POLICY_NONE))).map((t) => t.name)
    expect(baseline).not.toContain('read_guide')
  })
})
