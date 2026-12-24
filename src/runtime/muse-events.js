import { EventEmitter } from 'node:events'

/**
 * One runtime event stream for the open window(s) and the Mac host.
 *
 * Background work reports here — job progress, a result ready, a task step
 * that changed — instead of speaking as Em in the chat. `GET /api/muse/events`
 * is plain SSE; each event carries its `surfaceId` so a window picks what is
 * about its board.
 */

const PING_MS = 25_000

export function createEmEvents() {
  const emitter = new EventEmitter()
  emitter.setMaxListeners(0)
  const streams = new Set()

  return {
    emit(event) {
      if (!event?.type) return
      emitter.emit('event', { ...event, at: new Date().toISOString() })
    },

    /** Whether a window or the Mac host is following the stream right now. */
    listening() {
      return streams.size > 0 || emitter.listenerCount('event') > 0
    },

    subscribe(listener) {
      emitter.on('event', listener)
      return () => emitter.off('event', listener)
    },

    /** Serve `GET /api/muse/events`. The response stays open until the client leaves. */
    serve(req, res) {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      res.write('retry: 3000\n\n')
      const write = (event) => {
        if (!res.destroyed && !res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`)
      }
      emitter.on('event', write)
      const ping = setInterval(() => {
        if (!res.destroyed && !res.writableEnded) res.write(': ping\n\n')
      }, PING_MS)
      ping.unref?.()
      const stream = { res, close: () => {} }
      stream.close = () => {
        clearInterval(ping)
        emitter.off('event', write)
        streams.delete(stream)
        if (!res.writableEnded) res.end()
      }
      streams.add(stream)
      req.on('close', stream.close)
    },

    /** End every open stream so `server.close()` can finish. */
    closeAll() {
      for (const stream of [...streams]) stream.close()
    },

    get streamCount() {
      return streams.size
    },
  }
}
