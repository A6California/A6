export function slugify(name) {
  const slug = String(name)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  if (!slug) throw new Error('Name produced an empty slug')
  return slug
}

export function isDailyId(id) {
  return /^\d{4}-\d{2}-\d{2}$/.test(id)
}
