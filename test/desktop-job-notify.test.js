import { describe, expect, it } from 'vitest'
import { desktopJobNotification, parseSseBuffer, watchRuntimeEvents } from '../src/desktop/job-notify.js'

const ready = {
  type: 'job_ready',
  jobId: 'mj_1',
  surfaceId: 'project-q4',
  title: 'Solar Sails',
  boardTitle: 'Q4 plan',
  href: '/project/q4',
}

describe('Mac notification for background research', () => {
  it('notifies when a result is ready and A6 is not in front, and the click opens that board', () => {
    expect(desktopJobNotification(ready, { focused: false })).toEqual({
      title: 'Research ready',
      body: '“Solar Sails” is ready on Q4 plan.',
      route: '/project/q4',
      jobId: 'mj_1',
    })
  })

  it('stays quiet while the window is in front (the panel line and badge are enough)', () => {
    expect(desktopJobNotification(ready, { focused: true })).toBeNull()
  })

  it('never notifies for progress, failures, placement or tasks', () => {
    for (const type of ['job_progress', 'job_failed', 'job_applied', 'task']) {
      expect(desktopJobNotification({ ...ready, type }, { focused: false })).toBeNull()
    }
  })

  it('derives the route from the board when the event has none, and refuses odd routes', () => {
    expect(desktopJobNotification({ ...ready, href: undefined, surfaceId: 'daily-2026-09-26' }).route).toBe('/canvas/2026-09-26')
    expect(desktopJobNotification({ ...ready, href: 'https://example.com/x' })).toBeNull()
    expect(desktopJobNotification({ ...ready, href: '/project/../../etc' })).toBeNull()
  })

  it('parses the runtime event stream across chunk boundaries', () => {
    const first = parseSseBuffer('retry: 3000\n\ndata: {"type":"job_progress"}\n\ndata: {"type":"job_re')
    expect(first.events).toEqual([{ type: 'job_progress' }])
    const second = parseSseBuffer(`${first.rest}ady","jobId":"mj_1"}\n\n: ping\n\n`)
    expect(second.events).toEqual([{ type: 'job_ready', jobId: 'mj_1' }])
    expect(second.rest).toBe('')
  })

  it('follows the stream and reconnects after it drops', async () => {
    const encoder = new TextEncoder()
    let connects = 0
    const fetchImpl = async (url) => {
      connects += 1
      expect(url).toBe('http://127.0.0.1:7340/api/muse/events')
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ ...ready, jobId: `mj_${connects}` })}\n\n`))
          controller.close()
        },
      })
      return new Response(body, { status: 200 })
    }
    const seen = []
    const stop = watchRuntimeEvents('http://127.0.0.1:7340/home', (event) => seen.push(event.jobId), { fetchImpl, retryMs: 5 })
    await new Promise((resolve) => setTimeout(resolve, 60))
    stop()
    expect(seen.slice(0, 2)).toEqual(['mj_1', 'mj_2'])
  })
})
