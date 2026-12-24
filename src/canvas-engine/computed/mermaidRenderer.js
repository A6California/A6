/** Version-pinned Mermaid in an opaque sandbox; parent sanitizes returned SVG. */
import { MERMAID_RENDERER_VERSION, sanitizeSvg } from './computedObject.js'
import { A6_MERMAID_TOKENS, buildMermaidConfig } from './mermaidTheme.js'
import { contrastRatio, parseColor } from '../../../shared/designLint.js'

export const MERMAID_RENDER_TIMEOUT_MS = 12000
export const MERMAID_RUNTIME_URL = 'https://cdn.jsdelivr.net/npm/mermaid@11.6.0/dist/mermaid.min.js'
const MERMAID_RUNTIME_INTEGRITY = 'sha384-zkWMJO4sgpPUzyuOgDx8HB/K55glbAwajEpk1Go2NWRuPkPA/wIhoEJTuSkmOYrV'

const FLOWCHART_HEADER_RE = /^(?:flowchart(?:-v2|-elk)?|graph)(?:\s|$)/i
const FRONTMATTER_RE = /^(\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$))/
const FLOWCHART_RESERVED_LABELS = new Set([
  'end', 'subgraph', 'direction', 'classdef', 'class', 'style', 'linkstyle', 'click', 'interpolate',
])
const FLOWCHART_HAZARD_RE = /[\[\]{}()<>|;:%#`]|--|===|==>|-\./
const PIE_LIGHT_RGB = parseColor(A6_MERMAID_TOKENS.canvas)
const PIE_DARK_RGB = parseColor(A6_MERMAID_TOKENS.text)

function splitLeadingFrontmatter(source) {
  const text = String(source ?? '')
  const match = FRONTMATTER_RE.exec(text)
  return match ? { head: match[1], body: text.slice(match[1].length) } : { head: '', body: text }
}

function firstMermaidHeaderLine(body) {
  const lines = body.replace(/^\uFEFF/, '').split(/\r?\n/)
  let inDirective = false
  for (const line of lines) {
    const trimmed = line.trim()
    if (inDirective) {
      if (trimmed.includes('}%%')) inDirective = false
      continue
    }
    if (!trimmed || trimmed.startsWith('%%')) {
      if (trimmed.startsWith('%%{') && !trimmed.includes('}%%')) inDirective = true
      continue
    }
    return trimmed
  }
  return ''
}

function isFlowchartSource(body) {
  return FLOWCHART_HEADER_RE.test(firstMermaidHeaderLine(body))
}

function needsQuotedFlowchartLabel(label) {
  if (!label || label !== label.trim()) return true
  if (FLOWCHART_RESERVED_LABELS.has(label.toLowerCase())) return true
  return FLOWCHART_HAZARD_RE.test(label)
}

function replaceFlowchartQuotedLabels(line) {
  return line.replace(/\["([^"\\\n]*)"\]/g, (match, label) =>
    needsQuotedFlowchartLabel(label) ? match : `[${label}]`)
}

/**
 * Unquote safe flowchart labels so Mermaid draws SVG `<text>` instead of
 * foreignObject HTML, while leaving non-flowchart diagrams, directives,
 * comments, reserved keywords, and lexer-hazardous labels quoted.
 */
export function preferSvgTextLabels(source) {
  const { head, body } = splitLeadingFrontmatter(source)
  if (!isFlowchartSource(body)) return String(source ?? '')
  let inDirective = false
  const rewritten = body.split(/(\r?\n)/).map((part) => {
    if (part === '\n' || part === '\r\n') return part
    const trimmed = part.trim()
    if (inDirective) {
      if (trimmed.includes('}%%')) inDirective = false
      return part
    }
    if (trimmed.startsWith('%%')) {
      if (trimmed.startsWith('%%{') && !trimmed.includes('}%%')) inDirective = true
      return part
    }
    return replaceFlowchartQuotedLabels(part)
  })
  return head + rewritten.join('')
}

function compositeOver(color, base) {
  const alpha = color[3] ?? 1
  if (alpha >= 1) return color
  return [0, 1, 2].map((i) => color[i] * alpha + base[i] * (1 - alpha)).concat(1)
}

/** Choose `#FDFCFB` or `#1A1917` for a pie slice background to maximize WCAG contrast. */
export function pickPieSliceTextColor(fillColor) {
  const parsed = parseColor(fillColor)
  if (!parsed) return null
  const bg = compositeOver(parsed, PIE_LIGHT_RGB)
  return contrastRatio(PIE_LIGHT_RGB, bg) >= contrastRatio(PIE_DARK_RGB, bg)
    ? A6_MERMAID_TOKENS.canvas
    : A6_MERMAID_TOKENS.text
}

function hasClassName(attrs, className) {
  const match = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
  if (!match) return false
  return (match[1] ?? match[2] ?? '').split(/\s+/).includes(className)
}

function readFillColor(attrs) {
  const attrMatch = /(?:^|\s)fill\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
  if (attrMatch) return (attrMatch[1] ?? attrMatch[2] ?? '').trim()
  const styleMatch = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
  const styleText = styleMatch ? (styleMatch[1] ?? styleMatch[2] ?? '') : ''
  const fillMatch = /(?:^|;)\s*fill\s*:\s*([^;]+)/i.exec(styleText)
  return fillMatch ? fillMatch[1].trim() : ''
}

function collectPieSliceFills(svg) {
  const fills = []
  for (const match of svg.matchAll(/<path\b([^>]*)>/gi)) {
    const attrs = match[1]
    if (hasClassName(attrs, 'pieCircle')) fills.push(readFillColor(attrs))
  }
  return fills
}

function withFillStyleValue(styleText, color) {
  const trimmed = styleText.trim()
  if (!trimmed) return `fill: ${color}`
  if (/(?:^|;)\s*fill\s*:/i.test(trimmed)) {
    return trimmed.replace(/(^|;)\s*fill\s*:[^;]*/i, (_m, sep) => `${sep}${sep ? ' ' : ''}fill: ${color}`)
  }
  const sep = trimmed.endsWith(';') ? ' ' : '; '
  return `${trimmed}${sep}fill: ${color}`
}

function upsertFillAttr(attrs, color) {
  if (/(?:^|\s)fill\s*=\s*(?:"[^"]*"|'[^']*')/i.test(attrs)) {
    return attrs.replace(/(^|\s)fill\s*=\s*(?:"[^"]*"|'[^']*')/i, `$1fill="${color}"`)
  }
  return `${attrs} fill="${color}"`
}

function upsertStyleFill(attrs, color) {
  const styleRe = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i
  if (!styleRe.test(attrs)) return `${attrs} style="fill: ${color}"`
  return attrs.replace(styleRe, (_m, dq, sq) => `style="${withFillStyleValue(dq ?? sq ?? '', color)}"`)
}

/**
 * Post-process Mermaid pie SVGs so every slice percentage label meets WCAG AA
 * contrast against its own wedge fill (inline style overrides Mermaid's CSS).
 */
export function ensurePieSliceContrast(svg) {
  const text = String(svg || '')
  if (!text.includes('pieCircle') || !text.includes('slice')) return text
  const fills = collectPieSliceFills(text)
  if (!fills.length) return text
  let index = 0
  return text.replace(/<text\b([^>]*)>/gi, (match, attrs) => {
    if (!hasClassName(attrs, 'slice')) return match
    const color = pickPieSliceTextColor(fills[index++])
    if (!color) return match
    return `<text${upsertStyleFill(upsertFillAttr(attrs, color), color)}>`
  })
}

const CONTENT_PAD = 6
const MAX_OVERHANG = 0.25

const validBox = (bbox) => (bbox && [bbox.x, bbox.y, bbox.width, bbox.height].every(Number.isFinite) ? bbox : null)

function parseViewBox(text) {
  const match = /\sviewBox="([^"]*)"/.exec(text)
  if (!match) return null
  const [x, y, w, h] = match[1].trim().split(/[\s,]+/).map(Number)
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null
  return { match: match[0], x, y, w, h }
}

/** The viewBox's edges, each moved out only when the content is clipped there. */
function widenedEdges(view, box) {
  const { x, y, w, h } = view
  return {
    left: box.x < x ? box.x - CONTENT_PAD : x,
    top: box.y < y ? box.y - CONTENT_PAD : y,
    right: box.x + box.width > x + w ? box.x + box.width + CONTENT_PAD : x + w,
    bottom: box.y + box.height > y + h ? box.y + box.height + CONTENT_PAD : y + h,
  }
}

const isWithin = (view, e) => e.left >= view.x - 0.5 && e.top >= view.y - 0.5 && e.right <= view.x + view.w + 0.5 && e.bottom <= view.y + view.h + 0.5

const overhangsTooFar = (view, e) => view.x - e.left > view.w * MAX_OVERHANG
  || e.right - (view.x + view.w) > view.w * MAX_OVERHANG
  || view.y - e.top > view.h * MAX_OVERHANG
  || e.bottom - (view.y + view.h) > view.h * MAX_OVERHANG

/**
 * The SVG with its viewBox widened to hold everything drawn: some diagrams
 * (a chart's last axis label, a long edge label) draw past the box Mermaid
 * computed, and the page clips them. `bbox` is the drawn content's box in the
 * SVG's own units. Returns the SVG unchanged when nothing is clipped.
 *
 * @param {string} svg
 * @param {{ x: number, y: number, width: number, height: number } | null | undefined} bbox
 * @returns {string}
 */
export function fitSvgToContent(svg, bbox) {
  const text = String(svg || '')
  const box = validBox(bbox)
  const view = parseViewBox(text)
  if (!box || !view) return text
  // Only a side that is clipped moves, and by a little more than the clip.
  const edges = widenedEdges(view, box)
  if (isWithin(view, edges)) return text
  // A label that pokes out is a little over the edge; far more is something else, so leave the box alone.
  if (overhangsTooFar(view, edges)) return text
  const { left, top, right, bottom } = edges
  const round = (n) => Math.round(n * 100) / 100
  const widened = text
    .replace(view.match, ` viewBox="${round(left)} ${round(top)} ${round(right - left)} ${round(bottom - top)}"`)
  // Mermaid caps the diagram at its own width; the wider box needs the wider cap.
  return widened.replace(/max-width:\s*([\d.]+)px/, (_, px) => `max-width: ${round(Number(px) * (right - left) / view.w)}px`)
}

export function buildMermaidSrcDoc(source, nonce, config = buildMermaidConfig()) {
  const csp = [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net",
    "style-src 'unsafe-inline'",
    "img-src data:",
    "connect-src 'none'",
    "frame-src 'none'",
  ].join('; ')

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
</head>
<body>
<script>
(function () {
  var nonce = ${JSON.stringify(nonce)};
  var source = ${JSON.stringify(preferSvgTextLabels(source)).replace(/</g, '\\u003c')};
  var config = ${JSON.stringify(config).replace(/</g, '\\u003c')};
  function send(payload) {
    parent.postMessage(Object.assign({ type: 'a6-computed-mermaid', nonce: nonce }, payload), '*');
  }
  // The drawn content's box, so the parent can widen a viewBox that clips it.
  function contentBox(svg) {
    try {
      var holder = document.createElement('div');
      holder.style.cssText = 'position:absolute;left:0;top:0;visibility:hidden';
      holder.innerHTML = svg;
      document.body.appendChild(holder);
      var el = holder.querySelector('svg');
      var box = el && el.getBBox ? el.getBBox() : null;
      holder.remove();
      return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
    } catch (err) { return null; }
  }
  window.__a6RunMermaid = function () {
    try {
      var mermaid = globalThis.mermaid;
      if (!mermaid || typeof mermaid.render !== 'function') {
        send({ ok: false, error: 'Mermaid runtime failed to initialize' });
        return;
      }
      mermaid.initialize(config);
      mermaid.render('a6mmd', source).then(function (result) {
        var svg = result && result.svg ? result.svg : '';
        send({ ok: true, svg: svg, bbox: contentBox(svg) });
      }).catch(function (err) {
        send({ ok: false, error: String(err && err.message ? err.message : err) });
      });
    } catch (err) {
      send({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  };
  window.__a6MermaidLoadFailed = function () { send({ ok: false, error: 'Mermaid runtime failed to load' }); };
})();
</script>
<script src="${MERMAID_RUNTIME_URL}" integrity="${MERMAID_RUNTIME_INTEGRITY}" crossorigin="anonymous" onload="window.__a6RunMermaid()" onerror="window.__a6MermaidLoadFailed()"></script>
</body>
</html>`
}

export async function renderMermaidToSvg(source) {
  const text = typeof source === 'string' ? source.trim() : ''
  if (!text) throw new Error('Mermaid source is empty')

  const nonce = (globalThis.crypto?.randomUUID?.() || `mmd-${Date.now()}-${Math.random()}`)

  return new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe')
    iframe.setAttribute('sandbox', 'allow-scripts')
    iframe.setAttribute('aria-hidden', 'true')
    iframe.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;border:0'
    let settled = false

    const cleanup = () => {
      window.removeEventListener('message', onMessage); iframe.remove()
    }

    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cleanup()
      fn(value)
    }

    const onMessage = (event) => {
      if (event.source !== iframe.contentWindow) return
      const data = event.data
      if (!data || data.type !== 'a6-computed-mermaid' || data.nonce !== nonce) return
      if (!data.ok) {
        finish(reject, new Error(data.error || 'Mermaid render failed'))
        return
      }
      const svg = sanitizeSvg(ensurePieSliceContrast(fitSvgToContent(data.svg, data.bbox)))
      if (!svg) {
        finish(reject, new Error('Renderer returned unsafe or empty SVG'))
        return
      }
      finish(resolve, { svg, rendererVersion: MERMAID_RENDERER_VERSION })
    }

    const timer = setTimeout(() => finish(reject, new Error('Mermaid render timed out')), MERMAID_RENDER_TIMEOUT_MS)

    window.addEventListener('message', onMessage)
    iframe.srcdoc = buildMermaidSrcDoc(text, nonce)
    document.body.appendChild(iframe)
  })
}
