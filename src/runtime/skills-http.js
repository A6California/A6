import {
  discoverMarkdownSkills,
} from '../../server/agent-v2/skills/skillLoader.js'
import { filterAccessibleSkills } from '../../server/agent-v2/access/capabilityPolicy.js'
import { capturePagesEnabled } from './capture-pages.js'
import { editionsEnabledForVault } from './experimental-settings.js'
import { localCapabilityAccess } from './local-skills.js'
import { readJsonBody } from './request.js'
import {
  createBuiltinExtension,
  deleteVaultSkill,
  readVaultSkillsState,
  setSkillEnabled,
  writeVaultSkill,
} from '../vault/skills.js'

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function publicUserSkill(skill) {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    extends: skill.extends || null,
    triggers: Array.isArray(skill.triggers) ? skill.triggers : [],
    enabled: Boolean(skill.enabled),
    source: skill.source,
    format: skill.format,
    relpath: skill.relpath,
    status: skill.status,
    error: skill.error || null,
    updatedAt: skill.updatedAt || null,
  }
}

async function listSkillsPayload(vaultRoot, ctx) {
  const state = await readVaultSkillsState(vaultRoot)
  const disabledSet = new Set(state.disabledBuiltins)
  const [capturePages, editions] = await Promise.all([
    capturePagesEnabled(vaultRoot, ctx).catch(() => false),
    editionsEnabledForVault(vaultRoot, ctx).catch(() => false),
  ])
  // Pass empty disabledSkills here so disabled built-ins remain visible in Settings to toggle back on.
  const access = localCapabilityAccess({
    capturePages,
    editions,
    disabledSkills: [],
  })

  const extensionsByBuiltin = new Map()
  for (const skill of state.userSkills) {
    if (skill.status !== 'ok' || !skill.extends) continue
    const list = extensionsByBuiltin.get(skill.extends) || []
    list.push({ name: skill.name, enabled: skill.enabled, relpath: skill.relpath })
    extensionsByBuiltin.set(skill.extends, list)
  }

  const builtinSkills = filterAccessibleSkills(discoverMarkdownSkills(), access).map((sk) => ({
    id: sk.id,
    name: sk.name,
    description: sk.description || '',
    enabled: !disabledSet.has(sk.id),
    extendedBy: extensionsByBuiltin.get(sk.id) || [],
  }))

  const userSkills = state.userSkills.map(publicUserSkill)
  const validUsers = userSkills.filter((s) => s.status === 'ok')
  return {
    skillsDir: state.skillsDir,
    configPath: state.configPath,
    configError: state.configError,
    userSkills,
    builtinSkills,
    summary: {
      userTotal: userSkills.length,
      userEnabled: validUsers.filter((s) => s.enabled).length,
      extensions: validUsers.filter((s) => Boolean(s.extends)).length,
      invalid: userSkills.filter((s) => s.status !== 'ok').length,
      builtinTotal: builtinSkills.length,
      builtinEnabled: builtinSkills.filter((s) => s.enabled).length,
    },
  }
}

async function handleCreateSkill(req, res, vaultRoot) {
  const body = await readJsonBody(req)
  if (body?.action === 'customize_builtin') {
    const created = await createBuiltinExtension(vaultRoot, body.builtinId)
    if (created.error) {
      send(res, 400, { ok: false, error: created.error })
      return true
    }
    send(res, 200, {
      ok: true,
      created: created.created,
      relpath: created.relpath,
      skill: publicUserSkill({ ...created.skill, status: 'ok', format: 'file', triggers: [] }),
    })
    return true
  }

  const saved = await writeVaultSkill(vaultRoot, body, {
    overwrite: body?.overwrite === true || body?.update === true,
  })
  if (saved.error) {
    send(res, 400, { ok: false, error: saved.error })
    return true
  }
  send(res, 200, {
    ok: true,
    created: saved.created,
    relpath: saved.relpath,
    skill: publicUserSkill({ ...saved.skill, status: 'ok', format: 'file', triggers: [] }),
  })
  return true
}

async function handleToggleSkill(req, res, vaultRoot, slug) {
  const body = await readJsonBody(req)
  if (typeof body?.enabled !== 'boolean') {
    send(res, 400, { ok: false, error: 'enabled must be a boolean' })
    return true
  }
  try {
    const updated = await setSkillEnabled(vaultRoot, {
      slug,
      kind: body.kind === 'builtin' ? 'builtin' : 'user',
      enabled: body.enabled,
    })
    send(res, 200, { ok: true, ...updated })
  } catch (err) {
    send(res, err.code === 'SKILLS_CONFIG_UNREADABLE' ? 409 : 400, { ok: false, error: err.message })
  }
  return true
}

export async function handleSkillsApi(req, res, vaultRoot, ctx) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname

  if (req.method === 'GET' && path === '/api/skills') {
    send(res, 200, await listSkillsPayload(vaultRoot, ctx))
    return true
  }

  if (req.method === 'POST' && path === '/api/skills') {
    return handleCreateSkill(req, res, vaultRoot)
  }

  if (path.startsWith('/api/skills/')) {
    const slug = decodeURIComponent(path.slice('/api/skills/'.length))
    if (!slug) {
      send(res, 400, { ok: false, error: 'Missing skill slug' })
      return true
    }
    if (req.method === 'PATCH') return handleToggleSkill(req, res, vaultRoot, slug)
    if (req.method === 'DELETE') {
      const result = await deleteVaultSkill(vaultRoot, slug)
      send(res, 200, { ok: true, removed: result.removed })
      return true
    }
  }

  return false
}
