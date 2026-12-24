/**
 * read_style / list_styles — Em learns a visual style from reference images.
 *
 * The schemas load with the `read-style` skill; the handlers are always
 * registered so a call resolves on any later turn. A read style is saved to
 * the vault as `styles/{id}.json` so it can be reused and edited by hand.
 */

import { describeLayoutTree } from '../layout/layoutTree.js'
import { openRouterKeyFromCtx } from '../../account/openRouterKeyHelpers.js'
import { MAX_STYLE_REFERENCES, readStyleFromImages } from '../style/readStyle.js'
import { describeStyleCard } from '../style/styleCard.js'
import { formatForCard } from '../layout/composePage.js'

export const readSchema = {
  type: 'function',
  function: {
    name: 'read_style',
    description: 'Learn a reusable visual style from reference images on the canvas: palette, type pairing, grid, spacing, hierarchy, line character, recurring motifs, diagram language and an illustration brief. Pass every image of the same style together (up to 8) so the card captures what repeats, not one page\'s content. Saves the style to the vault and returns its id and a short description.',
    parameters: {
      type: 'object',
      properties: {
        shapeIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Image shape ids from the scene graph that share one style (1-8).',
        },
        name: {
          type: 'string',
          description: 'Optional short style name in the person\'s words, e.g. "Quiet editorial".',
        },
      },
      required: ['shapeIds'],
    },
  },
}

export const listSchema = {
  type: 'function',
  function: {
    name: 'list_styles',
    description: 'List the visual styles saved in this vault (plus the built-in a6-editorial default when not overridden on disk), with a one-line description of each.',
    parameters: { type: 'object', properties: {} },
  },
}

async function imageUrlForShape(shapeId, ctx) {
  const storeState = ctx.getStoreState?.()
  const shape = storeState?.shapes?.[shapeId]
  if (!shape) return { error: `Shape ${shapeId} not found on the canvas` }
  if (shape.type !== 'image') return { error: `Shape ${shapeId} is a ${shape.type}, not an image` }
  const src = storeState?.imageSources?.[shapeId] || shape.props?.src
  if (typeof src !== 'string' || !src) return { error: `Image ${shapeId} has no source data` }
  const w = Number(shape.props?.w ?? shape.w)
  const h = Number(shape.props?.h ?? shape.h)
  const size = w > 0 && h > 0 ? { w, h } : null
  if (src.startsWith('a6-asset://')) {
    if (!ctx.vaultRoot) return { error: `Image ${shapeId} is stored in the vault, which is not available here` }
    const { readAsset, parseAssetHref } = await import('../../../src/vault/assets.js')
    const hash = parseAssetHref(src)
    const asset = hash ? await readAsset(ctx.vaultRoot, hash) : null
    if (!asset?.bytes) return { error: `Image ${shapeId} is missing from the vault` }
    const ext = (asset.abs.split('.').pop() || 'png').toLowerCase()
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`
    return { url: `data:${mime};base64,${asset.bytes.toString('base64')}`, source: { shapeId, asset: src }, size }
  }
  if (src.startsWith('data:image/') || src.startsWith('https://')) {
    return { url: src, source: { shapeId }, size }
  }
  return { error: `Image ${shapeId} source is not readable by the server` }
}

/**
 * Up to `max` of a card's reference images as data/https URLs, so a review can
 * compare drawn pages with the references themselves. Vault assets are read
 * directly; canvas images only while they are still on the canvas.
 */
export async function referenceImageUrls(card, ctx = {}, max = 2) {
  const urls = []
  for (const source of card?.sources || []) {
    if (urls.length >= max) break
    let found = null
    if (typeof source?.asset === 'string' && source.asset.startsWith('a6-asset://') && ctx.vaultRoot) {
      const { readAsset, parseAssetHref } = await import('../../../src/vault/assets.js')
      const hash = parseAssetHref(source.asset)
      const asset = hash ? await readAsset(ctx.vaultRoot, hash).catch(() => null) : null
      if (asset?.bytes) {
        const ext = (asset.abs.split('.').pop() || 'png').toLowerCase()
        const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`
        found = `data:${mime};base64,${asset.bytes.toString('base64')}`
      }
    }
    if (!found && source?.shapeId) found = (await imageUrlForShape(source.shapeId, ctx).catch(() => ({}))).url || null
    if (found) urls.push(found)
  }
  return urls
}

export async function readHandler(args = {}, ctx = {}) {
  const ids = [...new Set((args.shapeIds || []).filter(id => typeof id === 'string' && id.trim()))]
    .slice(0, MAX_STYLE_REFERENCES)
  const resolved = await Promise.all(ids.map(id => imageUrlForShape(id, ctx)))
  const usable = resolved.filter(r => r.url)
  const skipped = resolved.filter(r => r.error).map(r => r.error)
  if (usable.length === 0) {
    return { status: 'error', error: 'None of those images could be read.', skipped }
  }

  const result = await readStyleFromImages({
    imageUrls: usable.map(r => r.url),
    name: args.name,
    sources: usable.map(r => r.source),
    apiKey: openRouterKeyFromCtx(ctx),
    fetchImpl: ctx.fetchImpl,
  })
  if (result.error) return { status: 'error', error: result.error, skipped }

  // The references' measured shape beats the model's guess at their aspect.
  const sizes = usable.map(r => r.size).filter(Boolean)
  if (sizes.length && result.card?.page) {
    const ratios = sizes.map(s => s.h / s.w).sort((a, b) => a - b)
    const ratio = ratios[Math.floor(ratios.length / 2)]
    result.card.page = {
      ...result.card.page,
      aspect: `1:${ratio.toFixed(2)}`,
      orientation: ratio > 1.05 ? 'portrait' : ratio < 0.95 ? 'landscape' : 'square',
    }
  }

  let saved = null
  if (ctx.vaultRoot) {
    const { saveStyleCard } = await import('../../../src/vault/styles.js')
    saved = await saveStyleCard(ctx.vaultRoot, result.card)
  }
  const card = saved?.card || result.card
  return {
    status: 'ok',
    styleId: card.id,
    name: card.name,
    confidence: card.confidence,
    references: usable.length,
    description: describeStyleCard(card),
    savedTo: saved?.relpath || null,
    replaced: saved?.replaced || false,
    guessed: card.notes,
    skipped,
    suggestedFormat: formatForCard(card),
    ...(card.structure ? { structure: describeLayoutTree(card.structure), structureTree: card.structure } : {}),
    next: `If the person asked for a page like the reference ("make the same", "recreate this"), load compose-layout and draw it with composeStyledPages, styleId "${card.id}", format "${formatForCard(card)}", in one call. Keep the reference's structure: a numbered set of points becomes one grid block, not a long list.${card.structure ? ' To keep the reference\'s arrangement as a live layout the person can edit, or to offer 2-3 layout options, use composeLayout and start from structureTree, filled with the real content.' : ''}`,
  }
}

function summarizeStyleCard(card) {
  return {
    styleId: card.id,
    name: card.name,
    about: card.about,
    confidence: card.confidence,
    ...(card.builtIn ? { builtIn: true } : {}),
  }
}

export async function listHandler(_args = {}, ctx = {}) {
  const { getBuiltInStyleCard, listStyleCards } = await import('../../../src/vault/styles.js')
  const saved = ctx.vaultRoot ? await listStyleCards(ctx.vaultRoot) : []
  const builtInCard = getBuiltInStyleCard()
  const overridden = saved.some(card => card.id === builtInCard.id)
  return {
    status: 'ok',
    styles: saved.map(summarizeStyleCard),
    builtIn: overridden ? [] : [summarizeStyleCard(builtInCard)],
  }
}
