import { describe, expect, it } from 'vitest'
import { toolActivityLine, toolOutcomeLine } from '../shared/emToolActivity.js'
import { describeThinkingTrace, describeToolOutcome } from '../src/services/museBoardAction.js'

describe('Em tool activity lines', () => {
  it('tells bash search and keyword search apart, with what each looks for', () => {
    expect(toolActivityLine('canvas_bash', { command: 'grep -rinE "pricing|price" /canvases' }))
      .toBe('Searching your boards (bash): grep -rinE "pricing|price" /canvases')
    expect(toolActivityLine('search_workspace', { queries: ['pricing', 'price'] }))
      .toBe('Searching your boards for “pricing”, “price”.')
  })

  it('names what other non-board tools are doing', () => {
    expect(toolActivityLine('web_search', { query: 'kiln prices 2026' })).toBe('Searching the web for “kiln prices 2026”.')
    expect(toolActivityLine('read_conversation', { board: 'yesterday' })).toBe('Reading the conversation on yesterday.')
    expect(toolActivityLine('read_conversation', { queries: ['glaze'] })).toBe('Searching past conversations for “glaze”.')
    expect(toolActivityLine('recall_research', { query: 'Fitbit' })).toBe('Checking saved research for “Fitbit”.')
    expect(toolActivityLine('memory', { action: 'save', content: 'x' })).toBe('Saving a note to memory.')
    expect(toolActivityLine('load_skill', { skill_id: 'board-synthesis' })).toBe('Loading the board synthesis skill.')
  })

  it('keeps the board lines the trace already uses', () => {
    expect(toolActivityLine('observe_canvas')).toBe('Scanning the canvas.')
    expect(toolActivityLine('create_shape', { type: 'note' })).toBe('Adding shapes to the canvas.')
  })

  it('clips a long command so the line stays one line', () => {
    const line = toolActivityLine('canvas_bash', { command: `grep -rin "${'x'.repeat(200)}" .` })
    expect(line.length).toBeLessThan(110)
    expect(line.endsWith('…')).toBe(true)
  })

  it('says what a search found', () => {
    const stdout = '/canvases/project-a.md:3:[n1 note] pricing\n/canvases/project-a.md:9:[n2 note] price\n/canvases/notes/2026-11-02.md:4:- Pricing\n'
    expect(toolOutcomeLine('canvas_bash', { exitCode: 0, stdout })).toBe('Found 3 lines in 2 files.')
    expect(toolOutcomeLine('canvas_bash', { exitCode: 0, stdout: 'project-a.md\nhome.md\n' })).toBe('Found 2 lines in 2 files.')
    expect(toolOutcomeLine('canvas_bash', { exitCode: 1, stdout: '' })).toBe('No match.')
    expect(toolOutcomeLine('canvas_bash', { error: 'command is empty' })).toBe('That search did not run.')
    expect(toolOutcomeLine('canvas_bash', { exitCode: 126, stdout: '', failed: 'too much output' })).toBe('That command failed: too much output.')
    expect(toolOutcomeLine('search_workspace', { matches: [{ boardTitle: 'A' }, { boardTitle: 'A' }, { boardTitle: 'B' }] }))
      .toBe('Found 3 matches on 2 boards.')
    expect(toolOutcomeLine('search_workspace', { matches: [] })).toBe('No match.')
    expect(toolOutcomeLine('canvas_bash_apply', { applied: 3, notApplied: ['x'] })).toBe('Changed 3 shapes, 1 line left for the canvas tools.')
    expect(toolOutcomeLine('canvas_bash_apply', { declined: true })).toBe('Not applied.')
    expect(toolActivityLine('canvas_bash_apply')).toBe('Putting your text edits on the board.')
    expect(toolOutcomeLine('create_shape', { id: 'x' })).toBe('')
  })

  it('the panel turns an old "Using x." line into words, never a raw name', () => {
    expect(describeThinkingTrace({ text: 'Using manipulate.' })).toBe('Updating the board')
    expect(describeThinkingTrace({ text: 'Using canvas_bash.' })).toBe('Searching your boards (bash).')
    expect(describeThinkingTrace({ text: 'Using web_search.' })).toBe('Searching the web')
    expect(toolActivityLine('react_to_message', { reaction: 'idea' })).toBe('')
    expect(describeThinkingTrace({ text: 'Using react_to_message.' })).toBe('')
    expect(describeToolOutcome({ type: 'tool_invoked', name: 'canvas_bash', result: { exitCode: 1, stdout: '' }, success: true })).toBe('No match.')
  })
})
