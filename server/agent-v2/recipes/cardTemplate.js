import { randomUUID } from 'crypto'
import { escapeHtml } from '../capabilities/research.js'

const FRAME_W = 920
const FRAME_H = 640
const PAPER = '#FBF8F4'
const LINEN = '#F5F3F1'

function createOp(type, config, recipeId) {
  return {
    opId: randomUUID(),
    actionType: 'create',
    params: {
      type,
      config: {
        ...config,
        meta: {
          ...(config.meta || {}),
          source: `recipe:${recipeId}`,
        },
      },
    },
  }
}

function updateOp(type, id, config, recipeId) {
  return {
    opId: randomUUID(),
    actionType: 'update',
    params: {
      type,
      id,
      config: {
        ...config,
        meta: {
          ...(config.meta || {}),
          source: `recipe:${recipeId}`,
        },
      },
    },
  }
}

function linkifyBullet(text) {
  const raw = String(text || '').trim()
  const md = raw.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/)
  if (md) return `<li><a href="${escapeHtml(md[2])}">${escapeHtml(md[1])}</a></li>`
  if (/^https?:\/\//.test(raw)) {
    const label = raw.replace(/^https?:\/\//, '').slice(0, 80)
    return `<li><a href="${escapeHtml(raw)}">${escapeHtml(label)}</a></li>`
  }
  return `<li>${escapeHtml(raw)}</li>`
}

export function buildBriefingHtml({
  title,
  subtitle = '',
  headline = '',
  bullets = [],
  workSummary = '',
  references = [],
  question = '',
  sourceUrls = [],
  createdAt = new Date().toISOString(),
}) {
  const safeTitle = String(title || 'Briefing').slice(0, 80)
  const safeSubtitle = String(subtitle || '').slice(0, 140)
  const safeHeadline = String(headline || safeTitle).slice(0, 200)
  const safeBullets = bullets.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 6)
  const safeWorkSummary = String(workSummary || '').trim().slice(0, 700)
  const safeReferences = references.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 5)
  const safeQuestion = String(question || '').trim().slice(0, 240)
  const sources = sourceUrls.map((url) => String(url || '').trim()).filter(Boolean).slice(0, 6)

  const bulletsHtml = safeBullets.map(linkifyBullet).join('')
  const referencesHtml = safeReferences.map((item) => `<li>${escapeHtml(item)}</li>`).join('')
  const sourcesHtml = sources
    .map((url) => `<li><a href="${escapeHtml(url)}">${escapeHtml(url.replace(/^https?:\/\//, '').slice(0, 80))}</a></li>`)
    .join('')

  return [
    `<h1>${escapeHtml(safeTitle)}</h1>`,
    safeSubtitle ? `<p class="recipe-subtitle">${escapeHtml(safeSubtitle)}</p>` : '',
    safeHeadline && safeHeadline !== safeTitle ? `<p><strong>${escapeHtml(safeHeadline)}</strong></p>` : '',
    safeWorkSummary ? `<h2>Previous work</h2><p>${escapeHtml(safeWorkSummary)}</p>` : '',
    bulletsHtml ? `<h2>Today's signals</h2><ul>${bulletsHtml}</ul>` : '',
    referencesHtml ? `<h2>Might be interesting</h2><ul>${referencesHtml}</ul>` : '',
    safeQuestion ? `<h2>Question</h2><p><strong>${escapeHtml(safeQuestion)}</strong></p>` : '',
    sourcesHtml ? `<h2>Sources</h2><ul>${sourcesHtml}</ul>` : '',
    `<p><em>Prepared by A6 — ${escapeHtml(new Date(createdAt).toLocaleString())}</em></p>`,
  ].filter(Boolean).join('')
}

/**
 * Build canvas ops for a daily briefing card. Updates in place when existingArtifact is set.
 */
export function buildDailyUpdateCard({
  recipeId,
  layoutVariant = 'document_only',
  existingArtifact = null,
  title,
  subtitle,
  headline,
  bullets = [],
  workSummary = '',
  references = [],
  question = '',
  sourceUrls = [],
  imageUrl = '',
  imageCitation = '',
  createdAt = new Date().toISOString(),
  x = 120,
  y = 120,
  appearance,
}) {
  const safeTitle = String(title || 'Morning briefing').slice(0, 80)
  const html = buildBriefingHtml({
    title: safeTitle,
    subtitle,
    headline,
    bullets,
    workSummary,
    references,
    question,
    sourceUrls,
    createdAt,
  })

  if (existingArtifact?.documentId) {
    return buildUpdateOps({
      recipeId,
      existingArtifact,
      safeTitle,
      html,
      imageUrl,
      appearance,
    })
  }

  if (appearance?.frame === false) {
    return buildSingleDocumentCreateOps({ recipeId, safeTitle, html, appearance, x, y })
  }

  if (layoutVariant === 'classic') {
    return buildClassicCreateOps({
      recipeId,
      safeTitle,
      subtitle,
      headline,
      html,
      imageUrl,
      imageCitation,
      appearance,
      x,
      y,
    })
  }

  return buildDocumentOnlyCreateOps({
    recipeId,
    safeTitle,
    html,
    imageUrl,
    imageCitation,
    appearance,
    x,
    y,
  })
}

/** The document's colour and shadow the recipe asked for; empty when it asked for none. */
function documentLook(appearance) {
  const look = {}
  if (appearance?.background) look.background = appearance.background
  if (typeof appearance?.shadow === 'boolean') look.shadow = appearance.shadow
  return look
}

/** The asked size, or the template's frame size. */
function frameSize(appearance) {
  return { w: appearance?.w || FRAME_W, h: appearance?.h || FRAME_H }
}

/** Where the document sits inside a frame of width `w`: narrower when an image shares the frame. */
function documentWidthInFrame(w, hasImage) {
  return hasImage ? w - 280 : w - 48
}

/** Size updates for an in-place run: only when the recipe asks for a size. */
function sizeUpdates(existingArtifact, appearance, hasImage) {
  if (!appearance?.w && !appearance?.h) return { frame: {}, document: {} }
  if (!hasFrame(existingArtifact)) {
    const size = {}
    if (appearance.w) size.w = appearance.w
    if (appearance.h) size.h = appearance.h
    return { frame: {}, document: size }
  }
  const frame = {
    w: appearance.w || existingArtifact.w || FRAME_W,
    h: appearance.h || existingArtifact.h || FRAME_H,
  }
  return { frame, document: { w: documentWidthInFrame(frame.w, hasImage), h: frame.h - 48 } }
}

function hasFrame(existingArtifact) {
  return Boolean(existingArtifact.frameId && existingArtifact.frameId !== existingArtifact.documentId)
}

/** One document on the board, no frame and no image: "just one document". */
function buildSingleDocumentCreateOps({ recipeId, safeTitle, html, appearance, x, y }) {
  return [
    createOp('document', {
      id: randomUUID(),
      x,
      y,
      w: appearance.w || FRAME_W - 48,
      h: appearance.h || FRAME_H - 48,
      title: safeTitle,
      content: html,
      background: PAPER,
      ...documentLook(appearance),
    }, recipeId),
  ]
}

/**
 * The recipe now says "one document" but the board still holds the old framed
 * card: put one document where the card was, then remove the old card. The
 * removal changes items already on the board, so it waits for the person's Apply.
 */
function buildUnframeOps({ recipeId, existingArtifact, safeTitle, html, appearance }) {
  const create = buildSingleDocumentCreateOps({
    recipeId,
    safeTitle,
    html,
    appearance,
    x: existingArtifact.x ?? 120,
    y: existingArtifact.y ?? 120,
  })
  const targets = [existingArtifact.frameId, existingArtifact.documentId, existingArtifact.imageId].filter(Boolean)
  const remove = {
    opId: randomUUID(),
    actionType: 'manipulate',
    params: { operation: 'delete', targets, params: { reason: 'recipe-one-document' } },
  }
  return [...create, remove]
}

function buildUpdateOps({ recipeId, existingArtifact, safeTitle, html, imageUrl, appearance }) {
  const framed = hasFrame(existingArtifact)
  if (framed && appearance?.frame === false) {
    return buildUnframeOps({ recipeId, existingArtifact, safeTitle, html, appearance })
  }
  const size = sizeUpdates(existingArtifact, appearance, Boolean(imageUrl || existingArtifact.imageId))
  const ops = [
    updateOp('document', existingArtifact.documentId, {
      title: safeTitle,
      content: html,
      ...size.document,
      ...documentLook(appearance),
    }, recipeId),
  ]
  if (!framed) return ops
  ops.unshift(updateOp('frame', existingArtifact.frameId, { label: safeTitle, ...size.frame }, recipeId))

  if (imageUrl && existingArtifact.imageId) {
    ops.push(updateOp('image', existingArtifact.imageId, { src: imageUrl }, recipeId))
  } else if (imageUrl && !existingArtifact.imageId) {
    const frameX = existingArtifact.x ?? 120
    const frameY = existingArtifact.y ?? 120
    const frameW = size.frame.w || existingArtifact.w || FRAME_W
    ops.push(createOp('image', {
      parentId: existingArtifact.frameId,
      x: frameX + frameW - 270,
      y: frameY + 40,
      w: 200,
      h: 200,
      src: imageUrl,
    }, recipeId))
  }

  return ops
}

function buildDocumentOnlyCreateOps({ recipeId, safeTitle, html, imageUrl, imageCitation, appearance, x, y }) {
  const frameId = randomUUID()
  const documentId = randomUUID()
  const { w: frameW, h: frameH } = frameSize(appearance)
  const docH = imageUrl ? frameH - 80 : frameH - 48
  const imageX = x + frameW - 240
  const ops = [
    createOp('frame', {
      id: frameId,
      x,
      y,
      w: frameW,
      h: frameH,
      label: safeTitle,
      background: LINEN,
    }, recipeId),
    createOp('document', {
      id: documentId,
      parentId: frameId,
      x: x + 24,
      y: y + 24,
      w: documentWidthInFrame(frameW, Boolean(imageUrl)),
      h: docH,
      title: safeTitle,
      content: html,
      background: PAPER,
      ...documentLook(appearance),
    }, recipeId),
  ]

  if (imageUrl) {
    const imageId = randomUUID()
    ops.push(createOp('image', {
      id: imageId,
      parentId: frameId,
      x: imageX,
      y: y + 40,
      w: 200,
      h: 200,
      src: imageUrl,
    }, recipeId))
    if (imageCitation) {
      ops.push(createOp('text', {
        parentId: frameId,
        x: imageX,
        y: y + 248,
        w: 200,
        h: 32,
        content: `Image: ${String(imageCitation).replace(/^https?:\/\//, '').slice(0, 72)}`,
        fontFamily: 'sans-serif',
        fontSize: 11,
        color: '#7A7472',
      }, recipeId))
    }
  }

  return ops
}

function buildClassicCreateOps({
  recipeId,
  safeTitle,
  subtitle,
  headline,
  html,
  imageUrl,
  imageCitation,
  appearance,
  x,
  y,
}) {
  const frameId = randomUUID()
  const INK = '#1A1917'
  const MUTED = '#7A7472'
  const safeSubtitle = String(subtitle || '').slice(0, 140)
  const safeHeadline = String(headline || safeTitle).slice(0, 160)

  const ops = [
    createOp('frame', {
      id: frameId,
      x,
      y,
      w: FRAME_W,
      h: FRAME_H,
      label: safeTitle,
      background: LINEN,
    }, recipeId),
    createOp('text', {
      parentId: frameId,
      x: x + 40,
      y: y + 34,
      w: 540,
      h: 28,
      content: safeSubtitle,
      fontFamily: 'sans-serif',
      fontSize: 14,
      fontWeight: 500,
      color: MUTED,
    }, recipeId),
    createOp('text', {
      parentId: frameId,
      x: x + 40,
      y: y + 78,
      w: imageUrl ? 500 : 800,
      h: 116,
      content: safeHeadline,
      fontFamily: 'serif',
      fontSize: 34,
      fontWeight: 700,
      color: INK,
    }, recipeId),
  ]

  if (imageUrl) {
    ops.push(createOp('image', {
      parentId: frameId,
      x: x + 650,
      y: y + 54,
      w: 220,
      h: 220,
      src: imageUrl,
    }, recipeId))
    if (imageCitation) {
      ops.push(createOp('text', {
        parentId: frameId,
        x: x + 650,
        y: y + 284,
        w: 220,
        h: 36,
        content: `Image: ${String(imageCitation).replace(/^https?:\/\//, '').slice(0, 72)}`,
        fontFamily: 'sans-serif',
        fontSize: 11,
        color: MUTED,
      }, recipeId))
    }
  }

  ops.push(createOp('document', {
    parentId: frameId,
    x: x + 40,
    y: y + 220,
    w: 830,
    h: 360,
    title: safeTitle,
    content: html,
    background: PAPER,
    ...documentLook(appearance),
  }, recipeId))

  return ops
}
