import {
  applyRenderFailure,
  applyRenderSuccess,
  createDefaultComputedMeta,
  createDefaultComputedProps,
  extractSvgText,
  fitComputedSizeToOutput,
  SVG_RENDERER_ID,
} from './computedObject.js'
import { renderComputedSource } from './rendererRegistry.js'

function makeRunId() {
  return globalThis.crypto?.randomUUID?.() || `computed-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function classifyComputedRenderError(error) {
  const message = error?.message || String(error)
  const normalized = message.toLowerCase()
  const result = (code, stage, retryable, action) => ({
    code, stage, retryable, recovery: { action, maxAttempts: retryable ? 2 : 1 },
  })
  if (normalized.includes('timed out')) return result('renderer_timeout', 'runtime', true, 'retry_render')
  if (/runtime (?:failed to initialize|missing)/.test(normalized)) return result('renderer_runtime_unavailable', 'runtime', false, 'stop_and_report')
  if (/unsupported (?:computed|mermaid) renderer version/.test(normalized)) return result('unsupported_renderer_version', 'capability', false, 'stop_and_report')
  if (normalized.includes('unsupported computed renderer')) return result('unsupported_renderer', 'capability', false, 'stop_and_report')
  if (/(?:parse|syntax|lexical) error/.test(normalized)) return result('renderer_source_invalid', 'source', true, 'edit_source_then_render')
  if (/source (?:is empty|must be|exceeds)/.test(normalized)) return result('invalid_computed_source', 'source', true, 'edit_source_then_render')
  if (/unsafe or empty svg|render(?:er|ed) output/.test(normalized)) return result('invalid_renderer_output', 'verification', false, 'stop_and_report')
  return result('renderer_failed', 'render', true, 'retry_render')
}

/**
 * Whether this render resizes the shape to its output. Mermaid refits on every
 * render so diagram text stays note-sized. A hand-written SVG scales with its
 * box, so only its first render fits; after that a resize (an 80 px icon
 * dragged to 240 px) survives every source edit and re-render.
 */
function shouldFitRender(props, result, fit) {
  if (!fit || result.outputKind !== 'svg') return false
  if (result.renderer !== SVG_RENDERER_ID) return true
  return !props.lastGoodOutput && props.renderedRevision == null
}

/**
 * `fit` sizes the shape to the rendered output so diagram text stays at its
 * natural (note-like) size instead of scaling with an arbitrary box. Pass
 * `fit: false` to keep the shape's box (an SVG created with an explicit w/h).
 */
export async function buildComputedRenderPatch(shape, { actor = 'user', fit = true } = {}) {
  const props = createDefaultComputedProps(shape?.props)
  const meta = createDefaultComputedMeta(shape?.meta)
  const runId = makeRunId()
  const renderedAt = new Date().toISOString()

  try {
    const result = await renderComputedSource(props)
    const nextProps = applyRenderSuccess(props, {
      ...result,
      runId,
      now: renderedAt,
    })
    const size = shouldFitRender(props, result, fit) ? fitComputedSizeToOutput(result.output, { renderer: result.renderer }) : null
    return {
      ok: true,
      patch: {
        ...(size ? { w: size.w, h: size.h } : {}),
        props: nextProps,
        meta: createDefaultComputedMeta({
          ...meta,
          computed: {
            ...meta.computed,
            lastRenderBy: actor,
            lastRenderRuntime: result.runtime,
            lastRenderDurationMs: result.durationMs,
            runCount: meta.computed.runCount + 1,
          },
        }),
      },
      receipt: {
        runId,
        status: 'verified',
        accepted: true,
        applied: true,
        verified: true,
        code: null,
        stage: 'verification',
        retryable: false,
        recovery: { action: 'none', maxAttempts: 0 },
        renderer: result.renderer,
        rendererVersion: result.rendererVersion,
        rendererTheme: nextProps.rendererTheme,
        ...(size ? { size } : {}),
        sourceRevision: nextProps.sourceRevision,
        renderedRevision: nextProps.renderedRevision,
        outputHash: nextProps.lastGoodOutputHash,
        visibleText: extractSvgText(result.output).slice(0, 1000),
        renderedAt,
      },
    }
  } catch (error) {
    const message = error?.message || String(error)
    const classification = classifyComputedRenderError(error)
    return {
      ok: false,
      error: message,
      patch: {
        props: applyRenderFailure(props, { error: message, runId }),
        meta: createDefaultComputedMeta({
          ...meta,
          computed: {
            ...meta.computed,
            lastRenderBy: actor,
            runCount: meta.computed.runCount + 1,
          },
        }),
      },
      receipt: {
        runId,
        status: 'failed',
        accepted: true,
        applied: false,
        verified: false,
        ...classification,
        renderer: props.renderer,
        rendererVersion: props.rendererVersion,
        sourceRevision: props.sourceRevision,
        renderedRevision: props.renderedRevision,
        outputHash: props.lastGoodOutputHash,
        error: message,
      },
    }
  }
}
