/**
 * Task Registry — in-process async task handles.
 *
 * A dumb Map of running Promises. The model decides when to spawn,
 * when to check, and what to do with results. No retry logic,
 * no timeouts, no routing — keep the registry dumb, keep the model smart.
 *
 * Scoped to a single request (created in the API handler, passed via ctx).
 * Naturally garbage-collected when the request ends.
 */

let counter = 0

export function createTaskRegistry() {
  const tasks = new Map()

  return {
    /**
     * Register a running Promise. Returns a unique taskId.
     * The promise should resolve to a result object or reject with an error.
     */
    spawn(label, promise) {
      const taskId = `task_${++counter}_${Date.now().toString(36)}`
      const entry = {
        taskId,
        label,
        startedAt: Date.now(),
        promise: promise
          .then(result => { entry.result = result; entry.status = 'done' })
          .catch(err => { entry.error = err.message || String(err); entry.status = 'error' }),
        status: 'running',
        result: null,
        error: null,
      }
      tasks.set(taskId, entry)
      return taskId
    },

    /**
     * Check the status of a task. Non-blocking — returns immediately.
     * Returns { status, result?, error?, elapsedMs }.
     */
    check(taskId) {
      const entry = tasks.get(taskId)
      if (!entry) return { status: 'not_found', error: `No task with id "${taskId}"` }

      const elapsedMs = Date.now() - entry.startedAt
      if (entry.status === 'done') {
        return { status: 'done', result: entry.result, elapsedMs }
      }
      if (entry.status === 'error') {
        return { status: 'error', error: entry.error, elapsedMs }
      }
      return { status: 'running', elapsedMs }
    },

    /**
     * Wait for a task to complete (with optional timeout).
     * Use sparingly — the point is to NOT block.
     */
    async await(taskId, timeoutMs = 30000) {
      const entry = tasks.get(taskId)
      if (!entry) return { status: 'not_found', error: `No task with id "${taskId}"` }

      const timeout = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Task timed out')), timeoutMs)
      )

      try {
        await Promise.race([entry.promise, timeout])
        return this.check(taskId)
      } catch {
        return { status: 'running', elapsedMs: Date.now() - entry.startedAt, note: 'timed out waiting' }
      }
    },

    /** Number of active (running) tasks. */
    get activeCount() {
      let n = 0
      for (const e of tasks.values()) if (e.status === 'running') n++
      return n
    },
  }
}
