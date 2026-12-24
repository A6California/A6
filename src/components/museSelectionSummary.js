import { asIdList } from '../runtime/store-state.js'

export function summarizeSelection(selectedIds, shapes = {}) {
  const ids = asIdList(selectedIds)
  if (!ids.length) return null
  if (ids.length === 1) {
    const shape = shapes[ids[0]] || {}
    const raw = String(
      shape.props?.text
      || shape.props?.content
      || shape.props?.title
      || shape.props?.label
      || shape.meta?.visualSummary
      || '',
    ).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    const label = raw ? `${raw.slice(0, 24)}${raw.length > 24 ? '…' : ''}` : null
    return { count: 1, label, type: shape.type || 'shape' }
  }
  const types = [...new Set(ids.map((id) => shapes[id]?.type).filter(Boolean))]
  return {
    count: ids.length,
    label: null,
    type: null,
    typeHint: types.length === 1 ? `${types[0]}s` : 'items',
  }
}
