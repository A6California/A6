/**
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CORE_TOOLS, executeToolCall, getCoreToolsForUser } from './index.js'

function createMockCtx() {
  const events = []
  const stored = new Map()
  return {
    userId: 'user-test',
    userEmail: 'test@example.com',
    surfaceId: 'surface-test',
    workflowJobsBeta: false,
    viewportCenter: { x: 500, y: 300 },
    sseWriter: { write: (event) => events.push(event) },
    kv: {
      set: vi.fn(async (key, value, opts = {}) => {
        if (opts?.nx && stored.has(key)) return null
        stored.set(key, value)
        return 'OK'
      }),
      rpush: vi.fn(async () => 1),
      lpush: vi.fn(async () => 1),
      ltrim: vi.fn(async () => 'OK'),
      expire: vi.fn(async () => 1),
      sadd: vi.fn(async () => 1),
      get: vi.fn(async (key) => stored.get(key) ?? null),
      del: vi.fn(async (key) => stored.delete(key) ? 1 : 0),
    },
    events,
    stored,
  }
}

describe('agent-v2 core tools registry', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('offers glance only when the host says it can draw one', async () => {
    const { CAPABILITY, resolveIdentityCapabilityAccess } = await import('../access/capabilityPolicy.js')
    const names = (tools) => tools.map((t) => t.function.name)
    const base = resolveIdentityCapabilityAccess({ userEmail: 'a@example.com', userId: 'a' })
    expect(names(getCoreToolsForUser({ userEmail: 'a@example.com' }))).not.toContain('glance')
    expect(names(getCoreToolsForUser({ capabilityAccess: base }))).not.toContain('glance')
    expect(names(getCoreToolsForUser({ capabilityAccess: { ...base, [CAPABILITY.BOARD_GLANCE]: true } }))).toContain('glance')
    expect(await executeToolCall({ name: 'glance', arguments: { target: 'changes' } }, {})).toEqual({ ok: false, reason: 'glance is not available here' })
    expect(await executeToolCall({ name: 'glance', arguments: { target: 'somewhere' } }, {})).toMatchObject({ error: 'Validation failed' })
  })

  it('exposes durable research through the typed core tool name', () => {
    const names = CORE_TOOLS.map((tool) => tool.function.name)

    expect(names).toContain('enqueue_research_report_job')
    expect(names).toContain('log_feedback')
    expect(names).toContain('report_bug')
    expect(names).not.toContain('enqueue_canvas_job')
  })

  it('dispatches enqueue_research_report_job and emits a job_created event', async () => {
    // Pinned to the cron queue so the KV assertions below stay about dispatch, not routing.
    // Research jobs are workflow-first by default now; runner selection and the
    // requeue-to-cron fallback are covered in enqueueCanvasJob.test.js.
    vi.stubEnv('MUSE_JOBS_DEFAULT_RUNNER', 'cron')
    const ctx = createMockCtx()

    const result = await executeToolCall(
      {
        name: 'enqueue_research_report_job',
        arguments: {
          topic: 'collaborative spatial intelligence',
          title: 'Collaborative Spatial Intelligence',
          outputStyle: 'deep_dive',
        },
      },
      ctx
    )

    expect(result.jobId).toMatch(/^mj_/)
    expect(result.status).toBe('queued')
    expect(ctx.kv.set).toHaveBeenCalledTimes(1)
    expect(ctx.kv.rpush).toHaveBeenCalledTimes(1)
    expect(ctx.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'job_created',
          jobId: result.jobId,
          jobType: 'research',
          title: 'Collaborative Spatial Intelligence',
          surfaceId: 'surface-test',
        }),
      ])
    )
  })

  it('rejects enqueue_research_report_job with short topic before touching KV', async () => {
    const ctx = createMockCtx()

    const result = await executeToolCall(
      {
        name: 'enqueue_research_report_job',
        arguments: { topic: 'ab' },
      },
      ctx,
    )

    expect(result).toMatchObject({
      status: 'error',
      error: 'Validation failed',
      errors: ['topic is required (min 3 characters)'],
    })
    expect(ctx.kv.set).not.toHaveBeenCalled()
    expect(ctx.kv.rpush).not.toHaveBeenCalled()
  })

  it('rejects web_search with empty query before paid API call', async () => {
    const ctx = createMockCtx()

    const result = await executeToolCall(
      { name: 'web_search', arguments: { query: '   ' } },
      ctx,
    )

    expect(result).toMatchObject({
      status: 'error',
      error: 'Validation failed',
      errors: ['query must be a non-empty string'],
    })
  })

  it.each([
    'verify_visual', 'review_layout', 'see_image', 'research', 'spawn_research', 'check_research',
    'recipes', 'list_recipes', 'enable_recipe', 'disable_recipe', 'list_user_recipes',
    'validate_recipe', 'draft_recipe', 'preview_recipe', 'approve_recipe', 'see_canvas', 'review_canvas',
  ])('no longer registers the retired tool %s', async (name) => {
    expect(CORE_TOOLS.map(tool => tool.function.name)).not.toContain(name)
    expect(await executeToolCall({ name, arguments: {} }, createMockCtx())).toEqual({ error: `Unknown tool: ${name}` })
  })

  it('keeps enqueue_canvas_job as a legacy dispatch alias', async () => {
    // Pin cron so this stays a dispatch/alias assertion, not an inline research run
    // (empty DEFAULT_RUNNER falls through to the inline runner and can hang on web search).
    vi.stubEnv('MUSE_JOBS_DEFAULT_RUNNER', 'cron')
    const ctx = createMockCtx()

    const result = await executeToolCall(
      {
        name: 'enqueue_canvas_job',
        arguments: {
          topic: 'prompt scaffolds for AI co-thinking',
          title: 'Prompt Scaffolds for AI Co-thinking',
        },
      },
      ctx
    )

    expect(result.jobId).toMatch(/^mj_/)
    expect(result.status).toBe('queued')
    expect(ctx.events.some((event) => event.type === 'job_created')).toBe(true)
  })
})
