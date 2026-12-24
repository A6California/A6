/**
 * The runtime's startServer for a spec that runs its own server in the test
 * process, with a close() that cannot hang.
 *
 * close() waits for every open socket. The page is still open then, and one
 * socket of it that stays (its live event stream can connect again) makes
 * close() wait until the test's time limit. That fails a test that had passed, and
 * hides the real error of one that had not.
 */
import { startServer as startRuntime } from '../../../src/runtime/serve.js'

/** Run `close` and keep dropping the sockets of `server` until it is done. */
export async function closeDroppingSockets(server, close) {
  const drop = setInterval(() => server.closeAllConnections(), 50)
  try {
    return await close()
  } finally {
    clearInterval(drop)
  }
}

export async function startServer(...args) {
  const started = await startRuntime(...args)
  return { ...started, close: () => closeDroppingSockets(started.server, started.close) }
}
