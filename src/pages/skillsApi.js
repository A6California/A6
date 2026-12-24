/** HTTP + Mac desktop helpers for Settings → Skills. */

export async function fetchSkills() {
  const res = await fetch('/api/skills')
  if (!res.ok) throw new Error('Skills could not be read.')
  return res.json()
}

export async function createVaultSkill({ name, description, extendsId = '' }) {
  const slug = String(name || '').trim().toLowerCase().replace(/\s+/g, '-')
  const body = extendsId
    ? `## Personal preferences\n\n- Add your preferred structure, tone, or rules here.`
    : `## Steps\n\n1. Describe what Em should do when this skill runs.\n2. Mention any board layout or formatting rules.`
  const res = await fetch('/api/skills', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: slug,
      description: String(description || '').trim() || `Custom skill: ${slug}`,
      ...(extendsId ? { extends: extendsId } : {}),
      body,
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || 'Could not create skill.')
  return data
}

export async function customizeBuiltinSkill(builtinId) {
  const res = await fetch('/api/skills', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'customize_builtin', builtinId }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || 'Could not create extension.')
  return data
}

export async function toggleSkillEnabled(slug, enabled, kind = 'user') {
  const res = await fetch(`/api/skills/${encodeURIComponent(slug)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled, kind }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || 'Could not update skill state.')
  return data
}

export async function deleteCustomSkill(slug) {
  const res = await fetch(`/api/skills/${encodeURIComponent(slug)}`, { method: 'DELETE' })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || 'Could not delete skill.')
  return data
}

export function desktopSkillsBridge() {
  if (typeof window === 'undefined') return null
  const api = window.a6Desktop
  if (!api?.openSkillsFolder || !api?.openSkillFile) return null
  return {
    openFolder: () => api.openSkillsFolder(),
    openFile: (slug) => api.openSkillFile(slug),
  }
}
