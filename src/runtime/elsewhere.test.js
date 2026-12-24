import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { vaultPaths } from '../lib/paths.js'
import { applyElsewhereToUserMessage, describeElsewhere, editedAgo, pointsToYesterday } from './elsewhere.js'

const NOW = new Date('2026-10-03T20:00:00Z')
const HOUR = 60 * 60 * 1000
const roots = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function board(file, document, hoursAgo) {
  await writeFile(file, JSON.stringify(document))
  const at = new Date(NOW.getTime() - hoursAgo * HOUR)
  await utimes(file, at, at)
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'a6-elsewhere-'))
  roots.push(root)
  const paths = vaultPaths(root)
  await mkdir(paths.projects, { recursive: true })
  await mkdir(paths.daily, { recursive: true })
  await board(paths.home, { title: 'Home', shapes: {
    a: { id: 'a', type: 'note', x: 0, y: 0, props: { content: 'Home note' } },
  } }, 1)
  await board(join(paths.daily, '2026-10-03.json'), { shapes: {
    c: { id: 'c', type: 'note', x: 0, y: 300, props: { content: 'Call mom' } },
    a: { id: 'a', type: 'note', x: 0, y: 0, props: { content: 'Saturday todo' } },
    b: { id: 'b', type: 'note', x: 0, y: 100, props: { content: 'Fix the bike' } },
    d: { id: 'd', type: 'note', x: 0, y: 400, props: { content: 'Groceries' } },
    img: { id: 'img', type: 'image', x: 0, y: 500, props: { src: 'a6-asset://x' } },
  } }, 2)
  await board(join(paths.projects, 'kitchen.json'), { title: 'Kitchen', shapes: {
    a: { id: 'a', type: 'note', x: 0, y: 0, props: { content: 'Oak or walnut?' } },
  } }, 30)
  await board(join(paths.projects, 'old.json'), { title: 'Old idea', shapes: {
    a: { id: 'a', type: 'note', x: 0, y: 0, props: { content: 'Stale' } },
  } }, 200)
  return root
}

describe('yesterday chat peek', () => {
  it('adds the last things they said in yesterday\'s daily chat', async () => {
    const vaultRoot = await fixture()
    const threads = vaultPaths(vaultRoot).threads
    await mkdir(threads, { recursive: true })
    const rows = [
      { role: 'user', content: 'Morning plan' },
      { role: 'assistant', content: 'Sure.' },
      { role: 'user', content: 'Honestly grumpy. John rewrote the\nmilestones slide.' },
      { role: 'user', content: 'Will sleep on it.' },
    ]
    await writeFile(join(threads, 'daily-2026-10-02.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n'))
    const { text, counts } = await describeElsewhere({ vaultRoot, surfaceId: 'home', message: 'slept on the grumpiness from yesterday', now: NOW })
    expect(text).toContain('Yesterday\'s daily board chat, what they said last: "Morning plan" · "Honestly grumpy. John rewrote the milestones slide." · "Will sleep on it."')
    expect(text).not.toContain('Sure.')
    expect(counts.yesterday).toBe(1)
  })

  it('leaves yesterday out when the message does not point back to it', async () => {
    const vaultRoot = await fixture()
    const threads = vaultPaths(vaultRoot).threads
    await mkdir(threads, { recursive: true })
    await writeFile(join(threads, 'daily-2026-10-02.jsonl'), JSON.stringify({ role: 'user', content: 'Honestly grumpy.' }))
    const { text } = await describeElsewhere({ vaultRoot, surfaceId: 'home', message: 'Feeling a lot better than last week.', now: NOW })
    expect(text).not.toContain('Yesterday')
    expect(pointsToYesterday('where were we?')).toBe(true)
    expect(pointsToYesterday('Make the notes blue')).toBe(false)
    expect(pointsToYesterday('I left off the title')).toBe(false)
  })

  it('says nothing when there was no chat yesterday', async () => {
    const vaultRoot = await fixture()
    const { text } = await describeElsewhere({ vaultRoot, surfaceId: 'home', now: NOW })
    expect(text).not.toContain('Yesterday')
  })
})

describe('elsewhere note', () => {
  it('lists other boards touched recently, newest first, in reading order', async () => {
    const vaultRoot = await fixture()
    const { text, counts } = await describeElsewhere({ vaultRoot, surfaceId: 'home', now: NOW })
    const lines = text.split('\n')
    expect(lines[0]).toContain('[ELSEWHERE')
    expect(lines[0]).toContain('Facts, not tasks')
    expect(lines[1]).toContain('Daily board 2026-10-03, edited 2h ago: "Saturday todo" · "Fix the bike" · "Call mom" (+1 more)')
    expect(lines[2]).toContain('Kitchen, edited yesterday: "Oak or walnut?"')
    expect(text).not.toContain('Home note')
    expect(text).not.toContain('Stale')
    expect(text).not.toContain('a6-asset://')
    expect(counts).toEqual({ boards: 2, items: 5 })
  })

  it('is empty when nothing else moved', async () => {
    const vaultRoot = await fixture()
    const result = await describeElsewhere({ vaultRoot, surfaceId: 'home', now: NOW, windowHours: 0.5 })
    expect(result).toEqual({ text: '', counts: { boards: 0, items: 0 } })
  })

  it('goes ahead of the message, and leaves it alone when empty', () => {
    expect(applyElsewhereToUserMessage('hi', '')).toBe('hi')
    expect(applyElsewhereToUserMessage('hi', '[ELSEWHERE]')).toBe('[ELSEWHERE]\n\nhi')
  })

  it('says when in plain words', () => {
    expect(editedAgo(5 * 60 * 1000)).toBe('just now')
    expect(editedAgo(3 * HOUR)).toBe('3h ago')
    expect(editedAgo(30 * HOUR)).toBe('yesterday')
    expect(editedAgo(50 * HOUR)).toBe('2 days ago')
  })
})
