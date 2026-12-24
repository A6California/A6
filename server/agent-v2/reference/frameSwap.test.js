import { describe, expect, it } from 'vitest'
import { planSwaps } from './frameSwap.js'

const entry = (url, role = 'safe') => ({ url, role, group: role })

describe('frame swaps', () => {
  const verdicts = {
    a: { held: true }, b: { held: false, reason: 'wall' }, c: { held: true }, d: { held: false, reason: 'blank' },
    n1: { held: false, reason: 'blank' }, n2: { held: true }, n3: { held: true }, n4: { held: true }, n5: { held: true },
  }
  const verdictFor = (url) => verdicts[url]

  it('gives an odd keeper slot to the best near miss that holds, in the same slot', () => {
    const plan = planSwaps({
      keepers: [entry('a'), entry('b', 'stretch'), entry('c'), entry('d', 'surprise')],
      nearMisses: [entry('n1', 'near'), entry('n2', 'near'), entry('n3', 'near')],
      verdictFor,
    })
    expect(plan.keepers.map((item) => item.url)).toEqual(['a', 'n2', 'c', 'n3'])
    expect(plan.keepers.map((item) => item.role)).toEqual(['safe', 'stretch', 'safe', 'surprise'])
    expect(plan.swaps.map((swap) => [swap.out.url, swap.in.url, swap.reason])).toEqual([['b', 'n2', 'wall'], ['d', 'n3', 'blank']])
    expect(plan.nearMisses).toEqual([])
    expect(plan.unheld).toEqual([])
  })

  it('keeps an odd keeper when no near miss holds, and drops near misses that do not hold', () => {
    const plan = planSwaps({ keepers: [entry('b')], nearMisses: [entry('n1', 'near')], verdictFor })
    expect(plan.keepers.map((item) => item.url)).toEqual(['b'])
    expect(plan.swaps).toEqual([])
    expect(plan.unheld.map((item) => item.url)).toEqual(['b'])
    expect(plan.nearMisses).toEqual([])
  })

  it('shows at most three held near misses', () => {
    const plan = planSwaps({
      keepers: [entry('a')],
      nearMisses: ['n1', 'n2', 'n3', 'n4', 'n5'].map((url) => entry(url, 'near')),
      verdictFor,
    })
    expect(plan.nearMisses.map((item) => item.url)).toEqual(['n2', 'n3', 'n4'])
  })

  it('treats a missing verdict as not held', () => {
    const plan = planSwaps({ keepers: [entry('zz')], nearMisses: [entry('n2', 'near')], verdictFor })
    expect(plan.swaps[0]).toMatchObject({ reason: 'no-picture' })
  })

  it('swaps first to another opened page of the same site that holds the frame', () => {
    const plan = planSwaps({
      keepers: [entry('a'), entry('b', 'stretch')],
      nearMisses: [entry('n2', 'near')],
      verdictFor: (url) => ({ ...verdicts, s1: { held: false }, s2: { held: true } })[url],
      siblingsFor: (keeper) => (keeper.url === 'b' ? [entry('s1', 'near'), entry('s2', 'near')] : []),
    })
    expect(plan.keepers.map((item) => item.url)).toEqual(['a', 's2'])
    expect(plan.swaps.map((swap) => [swap.out.url, swap.in.url, swap.sameSite])).toEqual([['b', 's2', true]])
    // The near miss stays a near miss.
    expect(plan.nearMisses.map((item) => item.url)).toEqual(['n2'])
  })

  it('never swaps in a near miss that repeats a kept page, and swaps a keeper that repeats another', () => {
    // n2 shows the same picture as a; c repeats a too (same site after a redirect).
    const same = { a: 'x', n2: 'x', c: 'x' }
    const clashes = (item, kept) => kept.some((other) => same[item.url] && same[item.url] === same[other.url])
    const plan = planSwaps({
      keepers: [entry('a'), entry('b'), entry('c')],
      nearMisses: [entry('n2', 'near'), entry('n3', 'near'), entry('n4', 'near')],
      verdictFor,
      clashes,
    })
    expect(plan.keepers.map((item) => item.url)).toEqual(['a', 'n3', 'n4'])
    expect(plan.swaps.map((swap) => [swap.out.url, swap.in.url, swap.reason])).toEqual([['b', 'n3', 'wall'], ['c', 'n4', 'duplicate']])
    // n2 is a repeat of a keeper, so it is not shown as a near miss either.
    expect(plan.nearMisses).toEqual([])
  })

  it('names a repeat it could not replace, so it is not counted as holding', () => {
    const clashes = (item, kept) => item.url === 'c' && kept.some((other) => other.url === 'a')
    const plan = planSwaps({ keepers: [entry('a'), entry('c')], nearMisses: [], verdictFor, clashes })
    expect(plan.keepers.map((item) => item.url)).toEqual(['a', 'c'])
    expect(plan.repeats).toEqual(['c'])
    expect(plan.unheld.map((item) => item.url)).toEqual(['c'])
  })
})
