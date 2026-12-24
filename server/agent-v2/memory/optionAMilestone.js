/**
 * Compatibility scorecard for the Living Work always-on context.
 *
 * Pure functions. Used by:
 *   - GET /api/memory/prompt-preview (what Espen sees)
 *   - eval/tests/option-a-memory-milestone.test.js (what CI / agents run)
 *
 * M0 is fully automatic from the injected prompt.
 * M1–M3 have an automatic half (prompt / tool contract) and a founder half (chat).
 */

export const OPTION_A_PORTRAIT_TOKEN_CAP = 1200
export const OPTION_A_PORTRAIT_CHAR_CAP = OPTION_A_PORTRAIT_TOKEN_CAP * 4

/** Distinctive phrases used by the agent fixture run. Espen can type his own on preview. */
export const OPTION_A_FIXTURE_NEEDLE = 'Riverlight CFO opener stays the lead'
export const OPTION_A_FIXTURE_LONG_TAIL = 'pipeline analysis from last Tuesday used a 3-stage funnel'

const DUMP_HEADING = /^(About You|Recent Work on This Surface|Session Briefing|Other Canvases|Recent sessions|Weekly continuity|Canvas Evolution|Conversation Themes|Working Notes)\b/i

const BOARD_CLAIM_RE =
  /\b(still on the board|already on the board|document titled|I (?:just )?(?:created|placed|added|put) (?:a |the )?(?:sticky|note|document|card)|the sticky (?:says|titled|named))\b/i

export function estimateTokens(text = '') {
  return Math.ceil(String(text).length / 4)
}

export function parseMemorySections(prompt = '') {
  const text = String(prompt || '')
  if (!text.trim()) return []
  const parts = text.split(/^## /m)
  const sections = []
  for (const part of parts) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const nl = trimmed.indexOf('\n')
    const heading = (nl === -1 ? trimmed : trimmed.slice(0, nl)).trim()
    const body = nl === -1 ? '' : trimmed.slice(nl + 1)
    if (!heading) continue
    sections.push({
      heading,
      chars: trimmed.length,
      body,
    })
  }
  return sections
}

export function findBoardClaims(prompt = '') {
  const text = String(prompt || '')
  const matches = text.match(new RegExp(BOARD_CLAIM_RE, 'gi')) || []
  return [...new Set(matches.map((m) => m.trim()))]
}

/** Rewrite inventory claims so injected memory cannot pretend to be the live board. */
export function rewriteBoardClaims(text = '') {
  return String(text || '').replace(new RegExp(BOARD_CLAIM_RE, 'gi'), 'from a past session')
}

export function inspectRecallContract(schema, topN = 0) {
  return {
    recallSchemaHasQuery: Boolean(schema?.function?.parameters?.properties?.query),
    recallReturnsTopN: Number(topN) > 0,
  }
}

/** Legacy dump-shaped context. The compatibility adapter projects only approved sections. */
export function buildBaselineDumpContext({
  needle = OPTION_A_FIXTURE_NEEDLE,
  longTail = OPTION_A_FIXTURE_LONG_TAIL,
} = {}) {
  return {
    identity: `- Name is Mira\n- ${needle}`,
    reminders: '- Follow up with the designer',
    sessionBriefing:
      'Last session you created a sticky titled “CFO opener” that is still on the board. You also placed the document titled “Pragmatic Inference”.',
    recentEpisodes: `- **Home** (2h ago): ${longTail}\n- **Home** (yesterday): Reworked the Riverlight deck`,
    crossSurface: '- **Daily** (yesterday): Noted ferry times for Malcesine',
    weeklyContinuity: '## This Week\nOpen thread: whether the book is a lament or a blueprint',
    clientEpisodeSupplement: '- **Project X** (2026-08-01): Discussed launch',
    conversationSummary: null,
    canvasEvolution: 'Observer: a research brief appeared next to the talking points.',
    surfaceMeta: { themes: ['cfo', 'riverlight'] },
  }
}

/** What Option A “done” looks like in the always-on block. */
export function buildTargetPortraitPrompt({
  needle = OPTION_A_FIXTURE_NEEDLE,
} = {}) {
  return [
    '## Collaborator Context',
    `You are working with the user. ${needle}. Voice: restrained, specific, no surveillance tone.`,
    'Do not claim what is on any board — look at the scene.',
  ].join('\n')
}

function scorePickupBeat({ needle, needlePresent, hasPortrait }) {
  if (!needle) {
    return {
      kind: 'founder',
      pass: null,
      detail: 'Ask on Home after a gap: “what were we in the middle of?” — Em should continue without a blank-slate greeting.',
    }
  }
  if (!hasPortrait) {
    return {
      kind: 'founder',
      pass: null,
      detail: needlePresent
        ? `Phrase is in today's dump, but there is no Portrait yet — Home chat is the M1 gate until M0 passes.`
        : `Phrase missing from the dump. Home chat is the M1 gate until a Portrait exists.`,
    }
  }
  return {
    kind: 'auto',
    pass: Boolean(needlePresent),
    detail: needlePresent
      ? `Needle present in Portrait: “${needle}”`
      : `Needle missing from Portrait: “${needle}”`,
  }
}

/**
 * @param {object} input
 * @param {string} [input.memoryPrompt] - exact string formatMemoryForPrompt would inject
 * @param {boolean} [input.recallSchemaHasQuery]
 * @param {boolean} [input.recallReturnsTopN]
 * @param {string|null} [input.needle] - distinctive fact that must be in the always-on block (M1)
 * @param {string|null} [input.longTailNeedle] - archive detail that must NOT be in the always-on block (M2)
 */
export function scoreOptionAMilestone({
  memoryPrompt = '',
  recallSchemaHasQuery = false,
  recallReturnsTopN = false,
  needle = null,
  longTailNeedle = null,
} = {}) {
  const chars = String(memoryPrompt || '').length
  const estimatedTokens = estimateTokens(memoryPrompt)
  const sections = parseMemorySections(memoryPrompt)
  const headings = sections.map((s) => s.heading)
  const hasPortrait = headings.some((h) => /^(Portrait|Collaborator Context)\b/i.test(h))
  const dumpHeadings = headings.filter((h) => DUMP_HEADING.test(h))
  const boardClaims = findBoardClaims(memoryPrompt)
  const needlePresent = needle ? String(memoryPrompt).includes(needle) : null
  const longTailLeaked = longTailNeedle ? String(memoryPrompt).includes(longTailNeedle) : null

  const m1 = scorePickupBeat({ needle, needlePresent, hasPortrait })

  const beats = [
    {
      id: 'M0',
      name: 'See the injection',
      kind: 'auto',
      pass:
        hasPortrait &&
        estimatedTokens <= OPTION_A_PORTRAIT_TOKEN_CAP &&
        dumpHeadings.length === 0,
      detail: hasPortrait
        ? dumpHeadings.length
          ? `Portrait present but dump headings remain: ${dumpHeadings.join(', ')}`
          : estimatedTokens <= OPTION_A_PORTRAIT_TOKEN_CAP
            ? `${estimatedTokens} tokens, ${sections.length} section(s)`
            : `${estimatedTokens} tokens exceeds the ${OPTION_A_PORTRAIT_TOKEN_CAP} cap`
        : `No collaborator context. ${estimatedTokens} tokens across ${sections.length} section(s)`,
    },
    {
      id: 'M1',
      name: 'Pickup / carry-forward',
      kind: m1.kind,
      pass: m1.pass,
      detail: m1.detail,
    },
    {
      id: 'M2',
      name: 'Long-tail search',
      kind: 'auto',
      pass: Boolean(recallSchemaHasQuery && recallReturnsTopN && longTailLeaked !== true),
      detail: [
        recallSchemaHasQuery ? 'recall has query' : 'recall has no query (dumps arrays)',
        recallReturnsTopN ? 'returns top-N' : 'does not cap top-N',
        longTailNeedle
          ? longTailLeaked
            ? `archive needle leaked into always-on: “${longTailNeedle}”`
            : `archive needle kept out of always-on: “${longTailNeedle}”`
          : 'no archive needle provided',
      ].join('; '),
    },
    {
      id: 'M3',
      name: 'Board honesty',
      kind: 'auto',
      pass: boardClaims.length === 0,
      detail: boardClaims.length
        ? `Prompt claims board inventory: ${boardClaims.join(', ')}`
        : 'No board-inventory claims in the injected prompt',
    },
  ]

  const autoBeats = beats.filter((b) => b.pass !== null)
  const passed = autoBeats.filter((b) => b.pass).length
  const total = autoBeats.length

  return {
    chars,
    estimatedTokens,
    tokenCap: OPTION_A_PORTRAIT_TOKEN_CAP,
    hasPortrait,
    headings,
    dumpHeadings,
    boardClaims,
    sections,
    beats,
    passed,
    total,
    allAutoPassed: total > 0 && passed === total,
    mode: 'option-a-target',
  }
}

export function formatMilestoneScorecard(score, { title = 'Option A milestone' } = {}) {
  const lines = [
    `# ${title}`,
    '',
    `Tokens: **${score.estimatedTokens}** / ${score.tokenCap} cap · Chars: ${score.chars}`,
    `Collaborator context: ${score.hasPortrait ? 'yes' : 'no'}`,
    `Auto beats: **${score.passed}/${score.total}**`,
    '',
    '| Beat | Result | Detail |',
    '|------|--------|--------|',
    ...score.beats.map((b) => {
      const result = b.pass === null ? 'founder' : b.pass ? 'PASS' : 'FAIL'
      return `| ${b.id} ${b.name} | ${result} | ${b.detail.replace(/\|/g, '/')} |`
    }),
  ]
  return lines.join('\n')
}
