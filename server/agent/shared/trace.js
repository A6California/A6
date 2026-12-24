/**
 * Local no-op tracing — LangSmith is not used in a6-local.
 */

export function isTracingEnabled() {
  return false
}

export function beginTrace() {
  return null
}

export async function endTrace() {}

export async function wrap(_name, fn) {
  return fn()
}

export function traceChild() {}

export function isReplayTraceCaptureEnabled() {
  return false
}

export function isReplayTraceCaptureAllowed() {
  return false
}

export function sanitizeForTrace(value) {
  return value
}

export function resolveTraceStringLimit() {
  return 8_000
}

export function traceProjectName() {
  return 'A6'
}
