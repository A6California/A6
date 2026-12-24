import { useCallback, useEffect, useState } from 'react'
import { SettingsRow, SettingsSection } from '../components/settings/SettingsRow.jsx'
import { ErrorLine } from '../components/settings/controls.jsx'

/** Memory the person can read and delete here: the facts Em saved (memory/facts.jsonl), the ones `a6 memory ls|rm` lists. */
async function fetchMemory() {
  const res = await fetch('/api/memory?kind=facts')
  if (!res.ok) throw new Error('Em’s memory could not be read.')
  const { items } = await res.json()
  return (Array.isArray(items) ? items : []).map((item) => ({
    id: item.id,
    text: String(item.content ?? item.text ?? '').trim(),
    savedAt: item.createdAt || item.savedAt || '',
  })).filter((item) => item.id && item.text)
}

async function deleteMemory(id) {
  const res = await fetch(`/api/memory/${encodeURIComponent(id)}`, { method: 'DELETE' })
  if (!res.ok) throw new Error('That memory could not be deleted.')
}

function savedOn(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : `Saved ${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`
}

const addId = (prev, id) => {
  const next = new Set(prev)
  next.add(id)
  return next
}

const removeId = (prev, id) => {
  if (!prev.has(id)) return prev
  const next = new Set(prev)
  next.delete(id)
  return next
}

/** Settings → Em → Memory: a plain list of what Em was asked to remember, a delete button on each. */
export function EmMemory() {
  const [items, setItems] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [deletingIds, setDeletingIds] = useState(() => new Set())

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setItems(await fetchMemory())
      setError('')
    } catch (failure) {
      setError(failure.message)
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { load() }, [load])

  async function remove(id) {
    setDeletingIds((prev) => addId(prev, id))
    try {
      await deleteMemory(id)
      setItems((current) => (current || []).filter((item) => item.id !== id))
      setError('')
    } catch (failure) {
      setError(failure.message)
    } finally {
      setDeletingIds((prev) => removeId(prev, id))
    }
  }

  return (
    <SettingsSection title="Memory" testId="settings-em-memory">
      {items === null && error && (
        <SettingsRow
          id="em.memory"
          description="Could not load what Em remembers."
          below={<ErrorLine testId="settings-memory-error">{error}</ErrorLine>}
        >
          <button
            type="button"
            className="settings-btn"
            disabled={loading}
            data-testid="settings-memory-retry"
            onClick={load}
          >
            {loading ? 'Retrying…' : 'Retry'}
          </button>
        </SettingsRow>
      )}
      {items !== null && error && <ErrorLine testId="settings-memory-error">{error}</ErrorLine>}
      {items && !items.length && (
        <SettingsRow id="em.memory" description="Nothing saved. Tell Em “remember that…” and it shows up here." />
      )}
      {items?.map((item, index) => {
        const isDeleting = deletingIds.has(item.id)
        return (
          <SettingsRow
            key={item.id}
            id={index === 0 ? 'em.memory' : undefined}
            label={item.text}
            description={savedOn(item.savedAt)}
            testId="settings-memory-item"
          >
            <button
              type="button"
              className="settings-btn settings-btn--quiet"
              disabled={isDeleting}
              aria-label={`Delete memory: ${item.text}`}
              data-testid="settings-memory-delete"
              onClick={() => remove(item.id)}
            >
              {isDeleting ? 'Deleting…' : 'Delete'}
            </button>
          </SettingsRow>
        )
      })}
    </SettingsSection>
  )
}
