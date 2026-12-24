export const SIDEBAR_WIDTH_KEY = 'a6:sidebar-width'
export const SIDEBAR_DEFAULT_WIDTH = 220
export const SIDEBAR_MIN_WIDTH = 200
export const SIDEBAR_MAX_WIDTH = 400

export function clampSidebarWidth(value, fallback = SIDEBAR_DEFAULT_WIDTH) {
  const next = Number(value)
  if (!Number.isFinite(next) || next <= 0) return fallback
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(next)))
}

export function readSidebarWidth(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(SIDEBAR_WIDTH_KEY)
    if (raw == null || raw === '') return SIDEBAR_DEFAULT_WIDTH
    return clampSidebarWidth(raw)
  } catch {
    return SIDEBAR_DEFAULT_WIDTH
  }
}
