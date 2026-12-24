/**
 * Swap odd keepers out: after capture, a keeper whose picture does not hold
 * the frame gives its slot to another page that does. First another page of
 * the same site (the site's pricing page for its integrations page), then the
 * best near miss, then pages the hunt opened for other reasons. Near misses
 * come ranked, so the first one that holds is the best. A keeper with no such
 * page stays and is named. Near misses that do not hold are dropped.
 */

const defaultPromote = (miss, keeper) => ({ ...miss, role: keeper.role, group: keeper.group })

/**
 * `verdictFor(url)` → { held, reason }. `siblingsFor(keeper)` → the keeper's
 * site's other opened pages, ranked. `clashes(entry, kept)` → true when the
 * entry repeats one already kept (the same picture, or the same site once
 * redirects are followed). Returns the new keepers (same slots, same order),
 * the near misses left to show (held, no repeats, at most `maxNear`), the
 * swaps made ({ out, in, reason, sameSite }), the keepers that still do not
 * hold, and the urls of keepers left in place that repeat another (`repeats`).
 */
const SWAP_DEFAULTS = Object.freeze({
  keepers: [],
  nearMisses: [],
  siblingsFor: () => [],
  promote: defaultPromote,
  clashes: () => false,
  maxNear: 3,
})

export function planSwaps(options) {
  const { keepers, nearMisses, verdictFor, siblingsFor, promote, clashes, maxNear } = { ...SWAP_DEFAULTS, ...options }
  const holds = (entry) => verdictFor(entry.url)?.held === true
  const used = new Set()
  const kept = []
  const fits = (entry, against = kept) => holds(entry) && !used.has(entry.url) && !clashes(entry, against)
  const swaps = []
  const repeats = []
  for (const keeper of keepers) {
    const repeat = holds(keeper) && clashes(keeper, kept)
    if (holds(keeper) && !repeat) {
      kept.push(keeper)
      continue
    }
    const same = (siblingsFor(keeper) || []).find((entry) => fits(entry))
    const miss = same || nearMisses.find((entry) => fits(entry))
    if (!miss) {
      if (repeat) repeats.push(keeper.url)
      kept.push(keeper)
      continue
    }
    used.add(miss.url)
    swaps.push({ out: keeper, in: miss, reason: swapReason(keeper, repeat, verdictFor), sameSite: Boolean(same) })
    kept.push(promote(miss, keeper))
  }
  const near = []
  for (const miss of nearMisses) {
    if (near.length < maxNear && fits(miss, [...kept, ...near])) near.push(miss)
  }
  const unheld = kept.filter((keeper) => !holds(keeper) || repeats.includes(keeper.url))
  return { keepers: kept, nearMisses: near, swaps, unheld, repeats }
}

function swapReason(keeper, repeat, verdictFor) {
  if (repeat) return 'duplicate'
  return verdictFor(keeper.url)?.reason || 'no-picture'
}
