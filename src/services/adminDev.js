/**
 * Client helper for local Admin Dev mode (`/api/admin-dev/*`).
 * Always fails closed to `{ enabled: false, flags: {} }` for public installs.
 */
import { useEffect, useState } from 'react'

const DISABLED_STATUS = Object.freeze({ enabled: false, flags: {} })
const ADMIN_DEV_CHANGED_EVENT = 'a6:admin-dev-changed'

/** Notify open views (Settings, EmVoiceDock) to refresh Admin Dev flags. */
export function announceAdminDevChanged() {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(ADMIN_DEV_CHANGED_EVENT))
}

export async function fetchAdminDevStatus() {
  try {
    const res = await fetch('/api/admin-dev/status')
    if (!res.ok) return DISABLED_STATUS
    const data = await res.json()
    return data?.enabled === true ? data : DISABLED_STATUS
  } catch {
    return DISABLED_STATUS
  }
}

export async function updateAdminDevFlags(flags) {
  try {
    const res = await fetch('/api/admin-dev/flags', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ flags }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return { error: data?.error || `HTTP ${res.status}` }
    announceAdminDevChanged()
    return data
  } catch (error) {
    return { error: String(error?.message || error) }
  }
}

export async function fetchAdminTraces(limit = 30) {
  try {
    const res = await fetch(`/api/admin-dev/traces?limit=${encodeURIComponent(String(limit))}`)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return { error: data?.error || `HTTP ${res.status}`, traces: [] }
    return { tracesDir: data.tracesDir || '', traces: Array.isArray(data.traces) ? data.traces : [] }
  } catch (error) {
    return { error: String(error?.message || error), traces: [] }
  }
}

export async function fetchAdminTraceDetail(name) {
  try {
    const res = await fetch(`/api/admin-dev/traces/${encodeURIComponent(name)}`)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return { error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (error) {
    return { error: String(error?.message || error) }
  }
}

/** Subscribe to Admin Dev status and flags when `active` is true. */
export function useAdminDev(active = true) {
  const [state, setState] = useState({ loaded: false, ...DISABLED_STATUS })

  useEffect(() => {
    if (!active) return undefined
    let cancelled = false
    const load = () => {
      fetchAdminDevStatus().then((status) => {
        if (!cancelled) setState({ loaded: true, ...status })
      })
    }
    load()
    const onChanged = () => load()
    window.addEventListener(ADMIN_DEV_CHANGED_EVENT, onChanged)
    return () => {
      cancelled = true
      window.removeEventListener(ADMIN_DEV_CHANGED_EVENT, onChanged)
    }
  }, [active])

  return state
}
