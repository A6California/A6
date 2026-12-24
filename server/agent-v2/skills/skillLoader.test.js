import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  parseSkillMarkdown,
  parseYamlFrontmatter,
  findMarkdownSkill,
  discoverMarkdownSkills,
  clearMarkdownSkillsCache,
  parseToolNames,
  MARKDOWN_SKILLS_ROOT,
} from './skillLoader.js'
import { getInlinedSkills } from './_registry.js'
import { executeSkillTool, getSkillDirectoryPrompt, getVisibleSkillInventory } from './index.js'
import { matchMarkdownSkillFromUserText } from './skillMatch.js'

describe('parseYamlFrontmatter', () => {
  it('parses simple keys', () => {
    expect(parseYamlFrontmatter('name: foo\ndescription: bar')).toEqual({
      name: 'foo',
      description: 'bar',
    })
  })

  it('parses quoted description', () => {
    const m = parseYamlFrontmatter('name: x\ndescription: "hello world"')
    expect(m.name).toBe('x')
    expect(m.description).toBe('hello world')
  })

  it('parses folded block with >', () => {
    const block = `name: test\ndescription: >\n  line one\n  line two`
    const m = parseYamlFrontmatter(block)
    expect(m.name).toBe('test')
    expect(m.description).toContain('line one')
    expect(m.description).toContain('line two')
  })
})

describe('parseSkillMarkdown', () => {
  it('splits frontmatter and body', () => {
    const raw = `---\nname: a\ndescription: b\n---\n\n# Hello\n\nBody here.\n`
    const { meta, body } = parseSkillMarkdown(raw)
    expect(meta.name).toBe('a')
    expect(meta.description).toBe('b')
    expect(body).toContain('# Hello')
    expect(body).toContain('Body here.')
  })

  it('reads the tools a skill borrows from its frontmatter', () => {
    const raw = `---\nname: a\ndescription: b\ntools: execute_canvas_program, mind_map\n---\n\nBody.\n`
    expect(parseSkillMarkdown(raw).toolNames).toEqual(['execute_canvas_program', 'mind_map'])
    expect(parseSkillMarkdown(`---\nname: a\n---\nBody`).toolNames).toEqual([])
    expect(parseToolNames('[mind_map, "read_map", mind_map]')).toEqual(['mind_map', 'read_map'])
    expect(parseToolNames('')).toEqual([])
  })

  it('compose-layout declares only its builder tool (Em checks her own layouts, P7), on disk and in the bundled copy', () => {
    const tools = ['execute_canvas_program']
    expect(findMarkdownSkill('compose-layout').toolNames).toEqual(tools)
    const inlined = getInlinedSkills().find((skill) => skill.id === 'compose-layout')
    expect(parseSkillMarkdown(inlined.raw).toolNames).toEqual(tools)
  })

  it('every bundled copy matches its SKILL.md on disk', () => {
    for (const skill of getInlinedSkills()) {
      const disk = findMarkdownSkill(skill.id)
      const hint = `${skill.id} — run "npm run skills:sync" to update server/agent-v2/skills/_registry.js`
      expect(disk, hint).toBeTruthy()
      expect(parseSkillMarkdown(skill.raw).body, hint).toBe(disk.body)
      expect(parseSkillMarkdown(skill.raw).toolNames, hint).toEqual(disk.toolNames)
    }
  })
})

describe('findMarkdownSkill', () => {
  it('resolves staging-tray by id', () => {
    clearMarkdownSkillsCache()
    const sk = findMarkdownSkill('staging-tray')
    expect(sk).toBeTruthy()
    expect(sk.id).toBe('staging-tray')
    expect(sk.body.length).toBeGreaterThan(50)
    expect(sk.description.length).toBeGreaterThan(20)
  })

  it('resolves research-report by id', () => {
    clearMarkdownSkillsCache()
    const sk = findMarkdownSkill('research-report')
    expect(sk).toBeTruthy()
    expect(sk.id).toBe('research-report')
    expect(sk.body).toContain('search_and_create_document')
  })

  it('no longer ships the retired organize-selection and pixel-placement skills', () => {
    clearMarkdownSkillsCache()
    for (const id of ['organize-selection', 'pixel-placement']) {
      expect(findMarkdownSkill(id), id).toBeNull()
      expect(getInlinedSkills().some((skill) => skill.id === id), id).toBe(false)
    }
  })

  it('returns null for unknown', () => {
    expect(findMarkdownSkill('nonexistent-skill-xyz')).toBeNull()
  })
})

describe('executeSkillTool', () => {
  it('load_skill returns instructions for staging-tray', async () => {
    const r = await executeSkillTool(
      { name: 'load_skill', arguments: { skill_id: 'staging-tray' } },
      {}
    )
    expect(r.error).toBeUndefined()
    expect(r.skill_id).toBe('staging-tray')
    expect(r.instructions).toContain('change_board')
  })

  it('load_skill returns tailored note for research-report', async () => {
    const r = await executeSkillTool(
      { name: 'load_skill', arguments: { skill_id: 'research-report' } },
      {}
    )
    expect(r.error).toBeUndefined()
    expect(r.note).toContain('search_and_create_document')
  })

  it('the visible inventory includes staging-tray', () => {
    expect(getVisibleSkillInventory({}).builtIn).toContain('staging-tray')
  })

  it('keeps a protected skill hidden and unloadable without capability access', async () => {
    const loaded = await executeSkillTool(
      { name: 'load_skill', arguments: { skill_id: 'capture-page' } },
      {}
    )

    expect(getVisibleSkillInventory({}).builtIn).not.toContain('capture-page')
    expect(loaded.code).toBe('CAPTURE_PAGES_OFF')
  })

  it('loads a protected skill only for an authorized request', async () => {
    const loaded = await executeSkillTool(
      { name: 'load_skill', arguments: { skill_id: 'capture-page' } },
      { capabilityAccess: { capturePages: true } }
    )

    expect(loaded.error).toBeUndefined()
    expect(loaded.skill_id).toBe('capture-page')
  })

  it('does not let a user skill reintroduce a protected companion tool', async () => {
    const loaded = await executeSkillTool(
      { name: 'load_skill', arguments: { skill_id: 'my-helper' } },
      {
        userSkills: [{
          id: 'custom-1',
          name: 'my-helper',
          body: 'Help with a report.',
          enabled: true,
          tools: [
            { function: { name: 'capture_page' } },
            { function: { name: 'custom_safe_tool' } },
          ],
        }],
      }
    )

    expect(loaded.companionTools.map(tool => tool.function.name)).toEqual(['custom_safe_tool'])
  })
})

describe('svg-graphics skill (A6 editorial house default & infographics)', () => {
  it('loads cleanly from disk and _registry.js in exact sync', async () => {
    clearMarkdownSkillsCache()
    const disk = findMarkdownSkill('svg-graphics')
    const inlined = getInlinedSkills().find((skill) => skill.id === 'svg-graphics')

    expect(disk).toBeTruthy()
    expect(inlined).toBeTruthy()

    const parsedInlined = parseSkillMarkdown(inlined.raw)
    expect(parsedInlined.meta.name).toBe('svg-graphics')
    expect(parsedInlined.meta.description).toBe(disk.description)
    expect(parsedInlined.body).toBe(disk.body)

    const loaded = await executeSkillTool(
      { name: 'load_skill', arguments: { skill_id: 'svg-graphics' } },
      {}
    )
    expect(loaded.error).toBeUndefined()
    expect(loaded.skill_id).toBe('svg-graphics')
    expect(loaded.instructions).toBe(disk.body)
  })

  it('exposes infographic metadata in skill directory and preserves svg-graphics routing', async () => {
    clearMarkdownSkillsCache()
    const disk = findMarkdownSkill('svg-graphics')
    const desc = disk.description.toLowerCase()

    expect(desc).toContain('infographics')
    expect(desc).toContain('editorial data spreads')
    expect(desc).toContain('comparative fact-boxes')
    expect(desc).toContain('visual explainers')
    expect(desc).toContain('annotated schematics')
    expect(desc).toContain('tufte-style data graphics')

    expect(getVisibleSkillInventory({}).builtIn).toContain('svg-graphics')

    const directoryPrompt = getSkillDirectoryPrompt({})
    expect(directoryPrompt).toContain('(`svg-graphics`)')
    expect(directoryPrompt).toContain('editorial infographics')

    const skills = [{ id: 'svg-graphics', name: 'svg-graphics' }]
    expect(matchMarkdownSkillFromUserText('draw an editorial diagram of the system', skills)?.skillId).toBe('svg-graphics')
    expect(matchMarkdownSkillFromUserText('use svg-graphics to make an editorial infographic', skills)?.skillId).toBe('svg-graphics')
  })

  it('places explicit 4-tier user-preference override precedence before house defaults', () => {
    clearMarkdownSkillsCache()
    const { body } = findMarkdownSkill('svg-graphics')

    const overrideIdx = body.indexOf('## Override precedence')
    const defaultIdx = body.indexOf('### A6 Editorial House Default')
    expect(overrideIdx).toBeGreaterThan(-1)
    expect(defaultIdx).toBeGreaterThan(overrideIdx)

    expect(body).toContain('What the user explicitly asks for this turn')
    expect(body).toContain('Local board visual context')
    expect(body).toContain('Saved user preference or vault style card')
    expect(body).toContain('A6 Editorial House Default')
    expect(body).toMatch(/never fight a user's requested look/i)
  })

  it('defines the single-accent Brick (#B4361C) + Ink-to-Stone ramp and forbids muted rainbows by default', () => {
    clearMarkdownSkillsCache()
    const { body } = findMarkdownSkill('svg-graphics')

    expect(body).toContain('Monocle Architectural Ink + Single Accent')
    for (const token of [
      '#FDFCFB',
      '#1A1917',
      '#5E5955',
      '#9C968E',
      '#CFCBC4',
      '#EAE6DF',
      '#F4F1EC',
      '#E6E2DC',
      '#D9D6D1',
      '#B4361C',
      '#F8E1D9',
      '#2C5570',
      '#3B6E57',
      '#C9971A',
      '#FCEFC4',
      '#8C8279',
    ]) {
      expect(body, `expected palette token ${token}`).toContain(token)
    }
    const tasteBarSection = body.slice(body.indexOf('## Taste bar'), body.indexOf('## Workflow'))
    expect(tasteBarSection).not.toContain('#C85A32')
    expect(body).toMatch(/never stack 4 muted colors/i)
    expect(body).toMatch(/strictly opt-in/i)
    expect(body).toMatch(/Never draw rectangular boxes or borders around every section/i)
    expect(body).toContain('0.75')
    expect(body).toContain('1.5')
    expect(body).toContain('2.25')
    expect(body).toMatch(/zero gradients/i)
    expect(body).toMatch(/zero drop shadows/i)
    expect(body).toMatch(/Corporate-Memphis/i)

    expect(body).toContain('Tufte data graphics')
    expect(body).toMatch(/direct-labeled ranked horizontal bars, dot-dumbbells, slopegraphs, and\s+Tufte small multiples/i)
    expect(body).toMatch(/modern borderless tonal ring\/pie/i)
    expect(body).toMatch(/zero outer ring border/i)
    expect(body).toMatch(/2px.*paper gaps/i)
    expect(body).toContain('Book-plate')
    expect(body).toContain('linocut')
    expect(body).toContain('Minimal marks and icons')
  })

  it('includes the quiet borderless Editorial Infographics (Monocle Briefing) blueprint and routing rules', () => {
    clearMarkdownSkillsCache()
    const { body } = findMarkdownSkill('svg-graphics')

    expect(body).toContain('## Editorial Infographics (Monocle Briefing)')
    expect(body).toContain('0.75px')
    expect(body).toContain('1.25–1.5px')
    expect(body).toContain('+0.08em')
    expect(body).toContain('Georgia')
    expect(body).toMatch(/zero legends/i)
    expect(body).toMatch(/zero gridlines/i)
    expect(body).toMatch(/tabular numerals/i)
    expect(body).toContain('by A6')
    expect(body).toContain('canvas_bash')
    expect(body).toContain('js-exec')
    expect(body).toContain('composeLayout')
    expect(body).toMatch(/Never default to raster image generation/i)
  })
})

describe('markdown skills cache', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    clearMarkdownSkillsCache()
  })

  it('reads the shipped skills folder once until the cache is cleared', () => {
    clearMarkdownSkillsCache()
    const readdir = vi.spyOn(fs, 'readdirSync')

    const first = discoverMarkdownSkills()
    expect(findMarkdownSkill('staging-tray')?.id).toBe('staging-tray')
    expect(discoverMarkdownSkills(MARKDOWN_SKILLS_ROOT)).toBe(first)
    expect(readdir).toHaveBeenCalledTimes(1)

    clearMarkdownSkillsCache()
    expect(discoverMarkdownSkills()).not.toBe(first)
    expect(readdir).toHaveBeenCalledTimes(2)
  })

  it('reads any other root fresh on every call', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a6-skills-'))
    try {
      fs.mkdirSync(path.join(root, 'alpha'))
      fs.writeFileSync(path.join(root, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: A\n---\n\nBody.\n')
      expect(discoverMarkdownSkills(root).map((s) => s.id)).toEqual(['alpha'])

      fs.mkdirSync(path.join(root, 'beta'))
      fs.writeFileSync(path.join(root, 'beta', 'SKILL.md'), '---\nname: beta\ndescription: B\n---\n\nBody.\n')
      expect(discoverMarkdownSkills(root).map((s) => s.id)).toEqual(['alpha', 'beta'])
      expect(findMarkdownSkill('beta', root)?.id).toBe('beta')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
