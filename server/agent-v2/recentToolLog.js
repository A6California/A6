/**
 * What Em did earlier in this turn, kept small so a bug report can name the
 * tools that ran and the ones that failed. Names and short error text only;
 * never arguments or results, which can hold board content.
 */

const MAX_TOOLS = 20
const MAX_ERRORS = 10
const ERROR_CHARS = 200

export function recordToolOutcome(ctx, toolCall, result) {
  if (!ctx || typeof ctx !== 'object') return
  const name = String(toolCall?.name || '').slice(0, 80)
  if (!name || name === 'report_bug') return
  const log = (ctx.recentToolLog ||= { tools: [], errors: [] })
  log.tools.push(name)
  if (log.tools.length > MAX_TOOLS) log.tools.shift()
  const error = result && typeof result === 'object' ? result.error : null
  if (error) {
    log.errors.push(`${name}: ${String(typeof error === 'string' ? error : JSON.stringify(error)).slice(0, ERROR_CHARS)}`)
    if (log.errors.length > MAX_ERRORS) log.errors.shift()
  }
}

/** Wrap a tool dispatcher so every call lands in the log. */
export function withToolLog(ctx, dispatch) {
  return async (toolCall, ...rest) => {
    const result = await dispatch(toolCall, ...rest)
    recordToolOutcome(ctx, toolCall, result)
    return result
  }
}
