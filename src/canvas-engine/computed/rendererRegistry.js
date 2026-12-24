import {
  MERMAID_RENDERER_ID,
  MERMAID_RENDERER_VERSION,
  SVG_RENDERER_ID,
  SVG_RENDERER_VERSION,
  getSvgNaturalSize,
  sanitizeSvg,
  validateComputedOutput,
  validateComputedSource,
} from './computedObject.js'
import { A6_MERMAID_THEME_ID } from './mermaidTheme.js'
import { withoutProgram } from '../../../shared/svgKitProgram.js'

const SVG_FENCE_RE = /^```(?:svg|xml)?[^\n]*\n([\s\S]*?)\n?```$/i

/** Em often wraps markup in a ```svg fence; the durable source may keep it. */
export function unwrapSvgSource(source) {
  const trimmed = String(source ?? '').replace(/^\uFEFF/, '').trim()
  const fenced = trimmed.match(SVG_FENCE_RE)
  return (fenced ? fenced[1] : trimmed).trim()
}

function svgSyntaxError(reason) {
  return new Error(`SVG source syntax error: ${reason}`)
}

/** Malformed XML would paint nothing in an <img>; name the parser's complaint. */
function assertWellFormedSvg(svg) {
  if (typeof DOMParser === 'undefined') return
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const failure = doc.getElementsByTagName('parsererror')[0]
  if (!failure) return
  const detail = String(failure.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 240)
  throw svgSyntaxError(`XML parse failure${detail ? ` (${detail})` : ''}. Close every tag and quote every attribute.`)
}

/**
 * Validate and sanitize hand-written SVG. Every failure message carries
 * "syntax error" so the receipt asks for a source edit, not a blind retry.
 */
export function renderSvgSource(source) {
  // A kit-drawn graphic carries its program in the source; the picture does not.
  const markup = withoutProgram(unwrapSvgSource(source)).replace(/^<\?xml[^>]*>\s*/i, '').replace(/^<!DOCTYPE[^>]*>\s*/i, '')
  // XML is case-sensitive: <SVG> is not an SVG element and would paint nothing.
  if (!/^<svg[\s>]/.test(markup) || !/<\/svg>$/.test(markup)) {
    throw svgSyntaxError('must be a complete <svg>...</svg> element, with a lowercase svg tag.')
  }
  // Parse first, so a malformed source names its XML error instead of reading as unsafe.
  assertWellFormedSvg(markup)
  const sanitized = sanitizeSvg(markup)
  if (!sanitized) throw svgSyntaxError('unsafe or invalid SVG markup.')
  if (!getSvgNaturalSize(sanitized, { preferExplicit: true })) {
    throw svgSyntaxError('the root <svg> needs a viewBox (e.g. viewBox="0 0 640 400") or numeric width and height.')
  }
  return sanitized
}

const RENDERERS = {
  [MERMAID_RENDERER_ID]: {
    id: MERMAID_RENDERER_ID,
    version: MERMAID_RENDERER_VERSION,
    theme: A6_MERMAID_THEME_ID,
    outputKind: 'svg',
    runtime: 'sandboxed-iframe',
    async render(source) {
      const { renderMermaidToSvg } = await import('./mermaidRenderer.js')
      const result = await renderMermaidToSvg(source)
      return result.svg
    },
  },
  [SVG_RENDERER_ID]: {
    id: SVG_RENDERER_ID,
    version: SVG_RENDERER_VERSION,
    outputKind: 'svg',
    runtime: 'inline-svg',
    async render(source) {
      return renderSvgSource(source)
    },
  },
}

export function listComputedRenderers() {
  return Object.values(RENDERERS).map(({ id, version, outputKind, runtime }) => ({ id, version, outputKind, runtime }))
}

export function getComputedRenderer(renderer) {
  return RENDERERS[renderer] || null
}

export async function renderComputedSource({ renderer, rendererVersion, source }) {
  const sourceValidation = validateComputedSource(source)
  if (!sourceValidation.ok) throw new Error(sourceValidation.error)

  const entry = getComputedRenderer(renderer)
  if (!entry) throw new Error(`Unsupported computed renderer: ${renderer || '(missing)'}`)
  if (rendererVersion && rendererVersion !== entry.version) {
    throw new Error(`Unsupported ${renderer} renderer version: ${rendererVersion}`)
  }

  const startedAt = performance.now()
  const rawOutput = await entry.render(sourceValidation.source)
  const output = entry.outputKind === 'svg' ? sanitizeSvg(rawOutput) : rawOutput
  const outputValidation = validateComputedOutput(output)
  if (!outputValidation.ok) throw new Error(outputValidation.error)

  return {
    renderer: entry.id,
    rendererVersion: entry.version,
    rendererTheme: entry.theme || null,
    outputKind: entry.outputKind,
    output,
    runtime: entry.runtime,
    durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
  }
}
