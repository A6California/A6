/**
 * Classic vs Lean + skill tools: nothing classic Em could do may vanish
 * without a decision.
 *
 * Lean replaced create_shape, update_shape, delete_shapes, connect_shapes and
 * place with change_board, and left other tools to skills. Nov 14 2026 showed
 * what happens with no check: font size, Mermaid diagrams, text colour, mind-map
 * colour and more were lost, and Em told the person "I can't".
 *
 * This test holds what the classic tools offered. Every word, type and
 * operation they took must have a home in change_board's schema, or be listed
 * below with the reason it has none. Every classic tool must be offered on the
 * skills profile, brought in by a skill, or listed with the reason it is not.
 * Taking a word off change_board fails here until someone decides where it lives.
 *
 * The lists of words, types and operations were read from the schemas of
 * create_shape, update_shape and connect_shapes until 21 Dec 2026, and are
 * written out below so the check outlives those tools.
 */
import { describe, expect, it } from 'vitest'
import { CAPABILITY } from '../access/capabilityPolicy.js'
import { localTurnTools } from '../../../src/runtime/local-turn-tools.js'
import { schema as changeBoardSchema, LOOK_KEYS } from './changeBoard.js'
import { discoverMarkdownSkills } from '../skills/skillLoader.js'
import { EM_PROFILES, toolsForProfile } from '../../../src/runtime/em-profiles.js'
import { LOOK_WORDS } from '../../../src/canvas-engine/shapes/shapeLook.js'
import { canvasBashSchema } from '../../../src/runtime/canvas-bash.js'

const changeProps = changeBoardSchema.function.parameters.properties.changes.items.properties
const changeWords = new Set(Object.keys(changeProps))
const describes = changeBoardSchema.function.description

// The words update_shape's props took (its schema listed them in prose) and the look words the board draws.
const CLASSIC_UPDATE_WORDS = [
  'content', 'color', 'title', 'shadow', 'textAlign', 'verticalAlign', 'background', 'matteFrame', 'hairlineBorder',
  'stroke', 'dash', 'rotation', 'geo', 'opacity', 'x', 'y', 'w', 'h',
]
const CLASSIC_WORDS = [...new Set([...CLASSIC_UPDATE_WORDS, ...LOOK_WORDS])]
// The types create_shape made and the operations update_shape ran.
const CLASSIC_CREATE_TYPES = ['note', 'card', 'document', 'text', 'image', 'arrow', 'line', 'frame', 'primitive', 'computed']
const CLASSIC_OPERATIONS = ['align', 'distribute', 'layout', 'move', 'style', 'connector', 'render', 'undo']

// A classic word change_board names differently, or does not take, and why.
const WORD_HOME = {
  content: 'text',
  background: 'color',
  fill: 'color',
  matteFrame: null, // image framing: set from the image style bar; kept in LOOK_KEYS so a call still lands
  hairlineBorder: null, // as matteFrame
}

const CREATE_TYPE_HOME = {
  note: 'note', card: 'card', document: 'document', text: 'text', frame: 'frame', image: 'image', computed: 'mermaid',
  primitive: 'rectangle',
  arrow: 'connect', // an arrow is a connect change
  line: null, // free-drawn lines: the person's pen; no Em turn has asked for one
}

const OPERATION_HOME = {
  align: 'align', distribute: 'distribute', layout: 'arrange', move: 'move',
  style: 'update', connector: 'update', render: 'update', // render: an update with new source redraws
  undo: null, // the person's Undo; Em never undoes on their behalf in lean
}

// Classic tools whose work change_board or observe_canvas now does, and the
// change_board words that do it. Each word must stay in change_board's schema.
const FOLDED = {
  create_shape: ['create'],
  update_shape: ['update', 'align', 'distribute', 'arrange'],
  delete_shapes: ['delete'],
  connect_shapes: ['connect'],
  edit_shape_content: ['text', 'search', 'replace', 'append'],
  transform_content: ['bold', 'highlight', 'markColor'],
  navigate_canvas: ['show', 'how'],
  read_shape_content: null, // observe_canvas with shapeIds (#317)
}

// Classic tools not offered on the skills profile, brought in by no skill and
// not folded in. Espen, Nov 14 2026: handed to the Skills for Em project to
// give each a skill home or drop. Remove a line when it gets a home.
// (place was here until Espen retired it on 21 Dec 2026: change_board places
// beside or into an item and arranges, aligns and distributes.)
const UNREACHABLE_PENDING_DECISION = {}

// Classic tools Lean + skill tools leaves out on purpose, and what does the job
// instead (Skills for Em, Nov 14 2026, with Espen's go-ahead to adjust).
// The tools it dropped (research, recipes, list_skills, review_layout,
// verify_visual) were removed from the code, so this list is empty until another goes.
const DROPPED_ON_LEAN = {}

describe('classic edit words have a home in change_board', () => {
  it('reads the classic word list', () => {
    expect(CLASSIC_WORDS).toEqual(expect.arrayContaining(['fontSize', 'textColor', 'rotation', 'geo', 'stroke', 'shadow']))
  })

  for (const word of CLASSIC_WORDS) {
    it(`"${word}"`, () => {
      const home = Object.prototype.hasOwnProperty.call(WORD_HOME, word) ? WORD_HOME[word] : word
      if (home === null) {
        // No schema word by decision, but a call that sends it must not be dropped.
        expect(LOOK_KEYS).toContain(word)
        return
      }
      if (['x', 'y', 'w', 'h', 'title', 'text'].includes(home)) return expect(changeWords.has(home)).toBe(true)
      // Named in the schema, so the model knows it can, and carried by the tool.
      expect(changeWords.has(home) || describes.includes(home)).toBe(true)
      expect(describes.includes(home) || ['color'].includes(home)).toBe(true)
      expect([...LOOK_KEYS, 'text', 'title', 'x', 'y', 'w', 'h'].includes(home)).toBe(true)
    })
  }

  it('names font size, text colour and outline in the update line the model reads', () => {
    const update = describes.split('\n').find((line) => line.startsWith('- update:'))
    for (const word of ['fontSize', 'textColor', 'stroke', 'fontWeight', 'rotation']) expect(update).toContain(word)
  })
})

describe('classic create types and operations have a home', () => {
  for (const type of CLASSIC_CREATE_TYPES) {
    it(`create "${type}"`, () => {
      expect(Object.prototype.hasOwnProperty.call(CREATE_TYPE_HOME, type)).toBe(true)
      const home = CREATE_TYPE_HOME[type]
      if (home === null) return
      if (home === 'connect') return expect(changeProps.op.enum).toContain('connect')
      expect(describes).toContain(`"${home}"`)
    })
  }

  for (const operation of CLASSIC_OPERATIONS) {
    it(`update_shape operation "${operation}"`, () => {
      expect(Object.prototype.hasOwnProperty.call(OPERATION_HOME, operation)).toBe(true)
      const home = OPERATION_HOME[operation]
      if (home !== null) expect(changeProps.op.enum).toContain(home)
    })
  }

  // These were connect_shapes' words (its work is change_board's `connect`): each keeps its home.
  const arrowWords = ['from', 'to', 'label', 'color', 'routing', 'bend', 'elbowAxis', 'arrowheadStart', 'arrowheadEnd', 'dash']
  for (const word of arrowWords) {
    it(`connect_shapes "${word}"`, () => {
      expect(changeWords.has(word)).toBe(true)
    })
  }
})

describe('every classic tool is reachable on Lean + skill tools, or listed', () => {
  // The list a local turn builds (src/runtime/local-turn-tools.js), with every capability on,
  // so gated tools (research jobs, capture, Linear) are checked too.
  const all = localTurnTools({ capabilityAccess: Object.fromEntries(Object.values(CAPABILITY).map((key) => [key, true])) })
  const offered = new Set(toolsForProfile(EM_PROFILES.skills, all).map((tool) => tool.function.name))
  const bySkill = new Set(discoverMarkdownSkills().flatMap((skill) => [
    ...(skill.toolNames || []),
    // a ```tools block: discoverMarkdownSkills calls it `tools`; load_skill returns it as companionTools
    ...(skill.tools || skill.companionTools || []).map((tool) => tool?.function?.name),
  ]))
  for (const tool of all) {
    const name = tool.function.name
    it(name, () => {
      const reachable = offered.has(name) || bySkill.has(name)
      if (reachable) {
        // A tool that became reachable comes off both lists.
        expect(UNREACHABLE_PENDING_DECISION[name]).toBeUndefined()
        expect(DROPPED_ON_LEAN[name]).toBeUndefined()
      } else if (Object.prototype.hasOwnProperty.call(FOLDED, name)) {
        for (const word of FOLDED[name] || []) {
          expect(changeProps.op.enum.includes(word) || changeWords.has(word), `${name}'s work moved to change_board "${word}", which is gone`).toBe(true)
        }
      } else {
        expect(UNREACHABLE_PENDING_DECISION[name] || DROPPED_ON_LEAN[name], `${name} is not offered on Lean + skill tools and no skill brings it. Give it a home, or list it with the reason.`).toBeDefined()
      }
    })
  }
})

describe('lean reads other boards\' saved conversations', () => {
  it('canvas_bash is always on and its files include each board\'s conversation', () => {
    expect(EM_PROFILES.skills.tools).toContain('canvas_bash')
    expect(canvasBashSchema.function.description).toContain('/conversations/<board>.md')
  })
})

describe('every skill can do what its Lean + skill tools text says', () => {
  const all = localTurnTools({ capabilityAccess: Object.fromEntries(Object.values(CAPABILITY).map((key) => [key, true])) })
  const names = new Set(all.map((tool) => tool.function.name))
  const offered = new Set(toolsForProfile(EM_PROFILES.skills, all).map((tool) => tool.function.name))
  // Lean text may still say a classic name to rule it out or to say what replaces it.
  const ruledOut = new Set(Object.keys({ ...FOLDED, ...UNREACHABLE_PENDING_DECISION, ...DROPPED_ON_LEAN }))
  for (const skill of discoverMarkdownSkills()) {
    const own = new Set([...(skill.toolNames || []), ...(skill.tools || []).map((tool) => tool?.function?.name)])
    it(`${skill.id}: its tools: line names real tools`, () => {
      for (const name of skill.toolNames || []) expect(names.has(name), `${skill.id} declares ${name}, which no turn offers`).toBe(true)
    })
    it(`${skill.id}: every tool its text names is reachable`, () => {
      const named = [...new Set([...skill.body.matchAll(/\b([a-z]+(?:_[a-z]+)+)\b/g)].map((match) => match[1]))]
        .filter((name) => names.has(name) && !ruledOut.has(name))
      const other = discoverMarkdownSkills().filter((s) => s.id !== skill.id)
      for (const name of named) {
        // Naming another skill's tool to send Em there is fine ("deep-research + enqueue_research_report_job").
        const elsewhere = other.some((s) => (s.toolNames || []).includes(name) || (s.tools || []).some((tool) => tool?.function?.name === name))
        expect(offered.has(name) || own.has(name) || elsewhere, `${skill.id} tells Em to use ${name}, which Lean + skill tools does not reach`).toBe(true)
      }
    })
  }
})
