/**
 * High-confidence markdown skill matching for load_skill enforcement.
 *
 * Used by the agent loop both to preload a clear skill match before the first
 * model round (UXR A6-222) and as a fallback when the model answered without
 * calling load_skill (UXR A6-217).
 * Matches are intentionally narrow — multi-word skill id/name tokens, `/slug`
 * commands or distinctive trigger phrases — so trivia and open chat are not
 * forced into skill loads.
 *
 * User-authored skills (A6-370) participate in the same matcher: exact slug /
 * humanized name tokens, plus explicit trigger phrases extracted from the
 * user-written description. No fuzzy / embedding / substring-soup matching.
 */

import { discoverMarkdownSkills, findMarkdownSkill } from './skillLoader.js'

/** Caps for untrusted user description → routing phrases (A6-370). */
export const USER_SKILL_PHRASE_LIMITS = Object.freeze({
  maxDescriptionChars: 500,
  maxPhrases: 12,
  minPhraseLen: 4,
  maxPhraseLen: 80,
})

function normalizeRoutingSlug(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
}

/**
 * Enabled user skills that do not collide with a built-in id/name.
 * Mirrors filterNonCollidingUserSkills in index.js without importing the
 * skills barrel (avoids a skillMatch ↔ index cycle).
 */
function filterUserSkillsForRouting(userSkills = []) {
  return (userSkills || []).filter((skill) => {
    // Match filterNonCollidingUserSkills: enabled must be truthy.
    if (!skill || !skill.enabled) return false
    const slug = normalizeRoutingSlug(skill.name)
    if (!slug) return false
    return !findMarkdownSkill(slug)
  })
}

/** Distinctive phrases → skill id (checked after exact id/name hits). */
export const HIGH_SIGNAL_SKILL_PHRASES = [
  // Meta asks first: making a skill, reporting a bug, or turning the board into
  // an Edition is what the person wants done, whatever topic the ask names
  // ("make a skill for my meeting notes", "report this bug in the mind map").
  {
    skillId: 'custom-skills',
    phrases: [
      'make a skill',
      'create a skill',
      'save this as a skill',
      'save it as a skill',
      'turn this into a skill',
      'make this a skill',
    ],
  },
  {
    skillId: 'feedback-and-bugs',
    phrases: [
      '#bug',
      'report this bug',
      'report a bug',
      'report this to the a6 team',
      'send this to the a6 team',
      'file a bug',
      'add this to the bug report',
      'add to the bug report',
      'add to my bug report',
    ],
  },
  {
    skillId: 'editions',
    phrases: [
      'make this an edition',
      'save this as an edition',
      'save as an edition',
      'edition from this',
      'starter edition',
      'morning edition',
      'from now on, like this',
      'from now on like this',
    ],
  },
  {
    skillId: 'compose-layout',
    phrases: [
      'magazine-style',
      'magazine style',
      'three-column page',
      '3-column page',
      'lay this out as',
      'compose layout',
      'compose-layout',
      'two-column layout',
      '2-column layout',
      'multi-page story',
      'page story',
      'in my saved style',
      'postcard series',
      'series of postcards',
      'set of slides',
      'carousel',
    ],
  },
  // "In this style" alone is a layout ask, but an SVG, icon or image in a style
  // is a graphic or a picture: leave those to svg-graphics or to Em.
  {
    skillId: 'compose-layout',
    phrases: ['in this style', 'in that style', 'in the same style'],
    unless: ['svg', 'icon', 'illustration', 'image', 'photo', 'picture', 'sparkline', 'diagram'],
  },
  {
    skillId: 'mind-maps',
    phrases: [
      'mind map',
      'mind-map',
      'mindmap',
      'mind maps',
      'brainstorm map',
      'org chart',
      'flowchart',
      'flow chart',
      'process flow',
      'decision flow',
    ],
  },
  {
    skillId: 'deep-research',
    phrases: [
      'deep dive on',
      'deep dive into',
      'deep research',
      'annotated bibliography',
      'thorough report on',
    ],
  },
  {
    skillId: 'research-report',
    phrases: [
      'research report on',
      'write a research report',
      'research this and put',
      'research report about',
    ],
  },
  {
    skillId: 'read-style',
    phrases: [
      'learn this style',
      'learn the style',
      'read this style',
      'read the style',
      'save this style',
      'save this look',
      'in the style of these',
      'copy this style',
      'saved styles',
    ],
  },
  // After compose-layout, mind-maps and read-style so their asks keep winning.
  // No bare "svg", "tufte", "sparkline" or "make an svg": export questions,
  // reading notes and research say those too. `unless` vetoes a file-format
  // ask ("convert this svg icon to png").
  {
    skillId: 'svg-graphics',
    phrases: [
      'tufte-style',
      'tufte style',
      'tufte chart',
      'tufte graphic',
      'tufte diagram',
      'small multiples',
      'slopegraph',
      'sparkline graphic',
      'sparkline chart',
      'draw a sparkline',
      'draw an svg',
      'draw it in svg',
      'svg icon',
      'svg graphic',
      'svg diagram',
      'svg illustration',
      'svg mark',
      'svg book cover',
      'vector mark',
      'editorial diagram',
      'book-plate illustration',
      'book illustration',
      'woodcut diagram',
      'linocut illustration',
    ],
    unless: ['export', 'to png', 'as png', 'to jpg', 'to jpeg', 'to pdf', 'as pdf'],
  },
  {
    skillId: 'staging-tray',
    phrases: [
      'staging tray',
      'staging-tray',
      'placed here for now',
      'put them somewhere for now',
      'drop them somewhere for now',
      'tidy up this corner',
      'these are all over the place',
    ],
  },
  // A one-off timed check-in beats the topic it names ("remind me at 3 to send
  // the meeting notes"). A recurring ask ("remind me every morning") is not a
  // check-in: that is an Edition or a recipe, so Em decides.
  {
    skillId: 'check-ins',
    phrases: [
      'remind me',
      'give me a reminder',
      'set a reminder',
      'a reminder to',
      'ping me',
      'nudge me',
      'check back on',
      'check back in',
      'check in with me',
    ],
    unlessWords: ['every', 'each', 'daily', 'weekly'],
  },
  {
    skillId: 'meeting-notes',
    phrases: [
      'meeting notes',
      'meeting transcript',
      'recap this meeting',
      'process meeting',
      'meeting recapper',
    ],
  },
  {
    skillId: 'board-synthesis',
    phrases: ['board synthesis', 'synthesize the board', 'synthesize my board'],
  },
  {
    skillId: 'reference-hunt',
    phrases: ['mood board', 'reference hunt', 'hunt references', 'find me references'],
  },
  {
    skillId: 'annotate',
    phrases: [
      'annotate this',
      'annotate the',
      'visual annotation',
      'mark up this',
      'markup this',
      'add margin notes',
      'margin notes',
      'marginalia',
      'red-pen',
      'red pen',
      'close reading',
      'close-read',
      'callout notes',
      'add callouts',
    ],
  },
  // After morning-briefing so its asks keep winning; reached when that skill
  // is not offered.
  {
    skillId: 'editions',
    phrases: [
      'daily briefing',
      'morning briefing',
      'this every weekday',
      'this every morning',
      'update my morning',
    ],
  },
]

function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/** True when `phrase` appears as a contiguous substring in `text`. */
export function containsPhrase(text, phrase) {
  const t = normalizeText(text)
  const p = normalizeText(phrase)
  if (!t || !p) return false
  return t.includes(p)
}

/**
 * Exact skill id or frontmatter name as a token (word-boundary-ish).
 * Hyphenated ids match when present as substrings with non-alnum bounds.
 * Token is always regex-escaped before use — safe for untrusted user strings.
 */
export function matchesSkillToken(text, token) {
  const t = normalizeText(text)
  const key = normalizeText(token)
  if (!t || !key) return false
  if (t === key) return true
  // Allow hyphenated ids / names as contiguous phrases
  if (key.includes('-') || key.includes(' ')) {
    return t.includes(key)
  }
  // Single word: require word boundary
  const re = new RegExp(`(?:^|[^a-z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^a-z0-9]|$)`)
  return re.test(t)
}

/**
 * Extract explicit trigger phrases from a user-authored skill description.
 *
 * Conservative only: quoted strings and comma/semicolon lists after an explicit
 * "triggers:" / "trigger phrases:" / "common triggers:" label. Free-form prose
 * is never sliced into phrase soup (2331b5d9 over-match warning).
 *
 * Never throws — empty / huge / regex-hostile input yields [].
 *
 * @param {unknown} description
 * @returns {string[]}
 */
export function extractUserSkillPhrases(description) {
  try {
    const {
      maxDescriptionChars,
      maxPhrases,
      minPhraseLen,
      maxPhraseLen,
    } = USER_SKILL_PHRASE_LIMITS
    const raw = String(description ?? '').slice(0, maxDescriptionChars)
    if (!raw.trim()) return []

    const found = []

    // Quoted trigger examples the author wrote deliberately.
    const quoteRe = /["“‘']([^"”“‘']+)["”’']/g
    let quoteMatch
    while ((quoteMatch = quoteRe.exec(raw)) !== null) {
      found.push(quoteMatch[1])
    }

    // Explicit trigger lists: "Triggers: foo, bar" / "Common triggers: …"
    const triggerLabel = /(?:common\s+)?triggers?(?:\s+phrases?)?\s*:\s*(.+)$/i
    const labeled = raw.match(triggerLabel)
    if (labeled?.[1]) {
      for (const part of labeled[1].split(/[,;|]/)) {
        found.push(part.replace(/^[\s"'“‘]+|[\s"'”’]+$/g, ''))
      }
    }

    const out = []
    const seen = new Set()
    for (const phrase of found) {
      const normalized = normalizeText(phrase)
      if (!normalized) continue
      if (normalized.length < minPhraseLen || normalized.length > maxPhraseLen) continue
      if (seen.has(normalized)) continue
      seen.add(normalized)
      out.push(normalized)
      if (out.length >= maxPhrases) break
    }
    return out
  } catch {
    return []
  }
}

/**
 * Build routing candidates from already-loaded user skills (no extra KV read).
 *
 * Built-in id collisions are dropped (built-in wins — same policy as the
 * Level-1 directory / load_skill). Routing id is the skill slug (`name`),
 * matching how load_skill resolves user skills. `name` is the humanized
 * space form so "generative thinking" matches a slug `generative-thinking`
 * the same way built-in frontmatter names match their ids.
 *
 * @param {Array<{id?: string, name?: string, description?: string, enabled?: boolean}>} [userSkills]
 * @returns {Array<{id: string, name: string, phrases: string[], source: 'user'}>}
 */
export function buildUserRoutingSkills(userSkills = []) {
  try {
    const safe = filterUserSkillsForRouting(Array.isArray(userSkills) ? userSkills : [])
    const out = []
    const seen = new Set()
    for (const skill of safe) {
      const slug = normalizeRoutingSlug(skill?.name)
      if (!slug || seen.has(slug)) continue
      seen.add(slug)
      const extendsId = normalizeRoutingSlug(skill?.extends) || null
      const humanName = slug.replace(/-/g, ' ')
      out.push({
        id: slug,
        name: humanName,
        ...(extendsId ? { extends: extendsId } : {}),
        // A one-word name like "notes" or "ideas" is a word people type all day
        // on a canvas, so bare-name routing would make that skill fire on most
        // turns — accidentally always-on, which is what progressive disclosure
        // exists to avoid. Built-in ids are curated and reviewed; user names are
        // not, so single-token user skills route on author-written triggers or
        // explicit /slug commands only. Extensions route through their built-in
        // or explicit /slug.
        nameRoutable: !extendsId && slug.includes('-'),
        phrases: extendsId ? [] : extractUserSkillPhrases(skill?.description),
        source: 'user',
      })
    }
    return out
  } catch {
    return []
  }
}

/**
 * `unless` vetoes on any substring ("export" also vetoes "exporting");
 * `unlessWords` only on a whole word, so "every" does not veto "everything".
 */
function isVetoed(text, entry) {
  return Boolean(
    entry.unless?.some((veto) => containsPhrase(text, veto))
    || entry.unlessWords?.some((word) => matchesSkillToken(text, word)),
  )
}

/**
 * The first curated phrase entry whose phrase is in `text`, skipping skills
 * not in `knownIds` and entries an `unless` phrase vetoes.
 */
function curatedPhraseHit(text, knownIds) {
  for (const entry of HIGH_SIGNAL_SKILL_PHRASES) {
    if (knownIds.size && !knownIds.has(entry.skillId)) continue
    if (isVetoed(text, entry)) continue
    const phrase = entry.phrases.find((candidate) => containsPhrase(text, candidate))
    if (phrase) return { skillId: entry.skillId, reason: `phrase:${phrase}` }
  }
  return null
}

/**
 * Explicit `/skill-id` command in the user's message (e.g. `/standup` or
 * `run /meeting-notes on this`). Always deterministic, including for
 * single-word user skills and extensions (which resolve to their built-in).
 */
export function matchExplicitSlashSkill(text, list = []) {
  const matches = text.matchAll(/(?:^|[\s(])\/([a-z0-9][a-z0-9-]{0,63})(?=$|[\s.,!?:;)])/g)
  for (const m of matches) {
    const token = m[1]
    const hit = list.find((sk) => String(sk?.id || '').toLowerCase() === token)
    if (!hit) continue
    if (hit.extends) {
      const targetVisible = list.some((sk) => String(sk?.id || '').toLowerCase() === hit.extends)
      if (!targetVisible) continue
      return { skillId: hit.extends, reason: `slash:/${token}` }
    }
    return { skillId: hit.id, reason: `slash:/${token}` }
  }
  return null
}

/**
 * The id and name a skill may be routed by in prose. A one-word token
 * ("annotate", "connectors", "editions") is a word people use in ordinary
 * sentences, so it never routes by itself: built-ins as well as user skills
 * reach a one-word skill through `/slug` or a curated phrase only.
 */
function proseRoutingTokens(sk) {
  const id = String(sk.id || '').toLowerCase()
  const name = String(sk.name || '').toLowerCase()
  return [
    { token: id, reason: 'exact-id' },
    { token: name === id ? '' : name, reason: 'exact-name' },
  ].filter(({ token }) => /[- ]/.test(token.trim()))
}

function matchExactSkillToken(text, list) {
  // Built-ins are listed first by the loop; first exact hit wins (built-in
  // precedence if a colliding user skill somehow slipped through).
  for (const sk of list) {
    if (!sk?.id || sk.nameRoutable === false) continue
    const hit = proseRoutingTokens(sk).find(({ token }) => matchesSkillToken(text, token))
    if (hit) return { skillId: sk.id, reason: hit.reason }
  }
  return null
}

function matchUserSkillPhrase(text, list) {
  // Per-skill phrases (user-authored descriptions). After curated HIGH_SIGNAL
  // so built-in precision is unchanged when phrases overlap.
  for (const sk of list) {
    if (!sk?.id || !Array.isArray(sk.phrases) || !sk.phrases.length) continue
    for (const phrase of sk.phrases) {
      if (containsPhrase(text, phrase)) return { skillId: sk.id, reason: `phrase:${phrase}` }
    }
  }
  return null
}

/**
 * @param {string} userText
 * @param {{ id: string, name?: string, phrases?: string[] }[]} [skills]
 * @returns {{ skillId: string, reason: string } | null}
 */
export function matchMarkdownSkillFromUserText(userText, skills = discoverMarkdownSkills()) {
  const text = normalizeText(userText)
  if (!text) return null

  const list = Array.isArray(skills) ? skills : []
  const knownIds = new Set(list.map((s) => s?.id).filter(Boolean))
  return matchExplicitSlashSkill(text, list)
    || matchExactSkillToken(text, list)
    || curatedPhraseHit(text, knownIds)
    || matchUserSkillPhrase(text, list)
}

/**
 * Select a high-confidence skill that has not already been loaded.
 */
export function selectSkillToLoad({
  userText,
  toolsUsed = [],
  hardNoMutationTools = false,
  skills,
} = {}) {
  if (hardNoMutationTools) return null
  if ((toolsUsed || []).includes('load_skill')) return null
  return matchMarkdownSkillFromUserText(userText, skills)
}

/** Backward-compatible name for the post-response soft-retry path. */
export function shouldRetryLoadSkill(args) {
  return selectSkillToLoad(args)
}
