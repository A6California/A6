import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { collectSkills, renderRegistry, syncSkillRegistry } from './sync-skill-registry.mjs'

function makeTempSkills() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a6-skills-sync-'))
  fs.mkdirSync(path.join(dir, 'beta-skill'))
  fs.writeFileSync(path.join(dir, 'beta-skill', 'SKILL.md'), '---\nname: beta-skill\n---\nBeta\n')
  fs.mkdirSync(path.join(dir, 'alpha-skill'))
  fs.writeFileSync(path.join(dir, 'alpha-skill', 'SKILL.md'), '---\nname: alpha-skill\n---\nAlpha\n')
  fs.mkdirSync(path.join(dir, 'not-a-skill'))
  return dir
}

test('collectSkills reads SKILL.md folders sorted alphabetically', () => {
  const dir = makeTempSkills()
  try {
    const entries = collectSkills(dir)
    assert.deepEqual(entries.map((e) => e.id), ['alpha-skill', 'beta-skill'])
    assert.equal(Buffer.from(entries[0].b64, 'base64').toString('utf8'), '---\nname: alpha-skill\n---\nAlpha\n')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('syncSkillRegistry writes _registry.js and detects drift in check mode', () => {
  const dir = makeTempSkills()
  const registryPath = path.join(dir, '_registry.js')
  try {
    assert.equal(syncSkillRegistry({ skillsRoot: dir, registryPath, check: true }).inSync, false)

    const written = syncSkillRegistry({ skillsRoot: dir, registryPath })
    assert.equal(written.updated, true)
    assert.equal(written.count, 2)
    assert.equal(syncSkillRegistry({ skillsRoot: dir, registryPath, check: true }).inSync, true)

    fs.writeFileSync(path.join(dir, 'alpha-skill', 'SKILL.md'), '---\nname: alpha-skill\n---\nUpdated\n')
    assert.equal(syncSkillRegistry({ skillsRoot: dir, registryPath, check: true }).inSync, false)

    const resynced = syncSkillRegistry({ skillsRoot: dir, registryPath })
    assert.equal(resynced.updated, true)
    assert.equal(fs.readFileSync(registryPath, 'utf8'), renderRegistry(collectSkills(dir)))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
