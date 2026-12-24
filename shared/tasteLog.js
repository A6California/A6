/**
 * The taste log: what the person said was wrong with a drawing, kept.
 *
 * One record per critique, one JSON object per line, in the vault at
 * memory/svg-taste.jsonl. The person's words are the data: `says` is always
 * verbatim. Each record can serve three ways: a rule (when a kind of fault
 * keeps recurring it becomes a line in the SVG skill or a geometry check,
 * named in `became`), an example for a critic, and a case to keep passing.
 */
import fs from 'node:fs'
import path from 'node:path'

/** Kinds of fault, in the person's terms. `other` until a new kind has earned a name. */
export const TASTE_KINDS = Object.freeze({
  character: 'a part lost what makes it read as the thing it is',
  expression: 'a face or figure no longer says what it said',
  primaryLine: 'a line drawn in one go came out traced, broken or bent by what it touches',
  joins: 'lines do not come together cleanly: ends off the middle, soft corners, gaps',
  inFront: 'what is behind shows through, is cut by hand, or breaks into what is in front',
  depth: 'a solid thing does not sit right to the camera or the light: its angle, which sides show, where the shadow falls',
  weight: 'a line or shape is too heavy or too light for the rest',
  proportion: 'size, spacing or placement is off',
  colour: 'a colour or tint is wrong or missing',
  method: 'how the work should be done, not one fault',
  other: 'not yet one of the above',
})

export const TASTE_VERDICTS = Object.freeze(['open', 'better', 'fixed', 'worse'])
export const TASTE_FILE = path.join('memory', 'svg-taste.jsonl')

const text = value => String(value ?? '').trim()

/**
 * A record ready to save. `picture` and `says` are required; everything else
 * has a plain default. Throws with the reason when the record cannot be kept.
 */
export function tasteRecord(fields = {}) {
  const record = { ...RECORD_DEFAULTS, at: new Date().toISOString().slice(0, 10), ...withoutEmpty(fields) }
  checkRecord(record)
  const kept = { at: text(record.at), picture: text(record.picture), own: Boolean(record.own), drawing: text(record.drawing), part: text(record.part), kind: record.kind, says: text(record.says), fix: text(record.fix), verdict: record.verdict, became: text(record.became) }
  return { id: record.id || `${kept.at}-${fingerprintOf(`${kept.picture}|${kept.part}|${kept.says}`)}`, ...kept }
}

const RECORD_DEFAULTS = Object.freeze({ own: false, drawing: '', part: '', kind: 'other', fix: '', verdict: 'open', became: '', id: null })

/** The given fields without the ones left undefined, so a default fills them. */
const withoutEmpty = fields => Object.fromEntries(Object.entries(fields || {}).filter(([, value]) => value !== undefined))

function checkRecord({ picture, says, kind, verdict }) {
  if (!text(picture)) throw new Error('a taste record needs the picture it is about')
  if (!text(says)) throw new Error("a taste record needs the person's own words in `says`")
  if (!(kind in TASTE_KINDS)) throw new Error(`kind must be one of ${Object.keys(TASTE_KINDS).join(', ')}`)
  if (!TASTE_VERDICTS.includes(verdict)) throw new Error(`verdict must be one of ${TASTE_VERDICTS.join(', ')}`)
}

function fingerprintOf(value) {
  let hash = 2166136261
  for (let i = 0; i < value.length; i += 1) { hash ^= value.charCodeAt(i); hash = Math.imul(hash, 16777619) }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** Every record in a log file, oldest first. A missing file is an empty log. */
export function readTaste(file) {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').filter(line => line.trim()).map(line => JSON.parse(line))
}

/** Add records to a log file, skipping any already there (same id). Returns how many were added. */
export function appendTaste(file, records) {
  const have = new Set(readTaste(file).map(record => record.id))
  const fresh = (Array.isArray(records) ? records : [records]).map(tasteRecord).filter(record => !have.has(record.id))
  if (!fresh.length) return 0
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, `${fresh.map(record => JSON.stringify(record)).join('\n')}\n`)
  return fresh.length
}

/**
 * What the log says so far: how many critiques of each kind, how many of
 * those became a rule or a check, and the kinds that recur with no rule yet,
 * which are the next ones worth writing down. `other` holds praise and
 * one-offs, so it never asks for a rule.
 */
export function tasteSummary(records) {
  const kinds = Object.keys(TASTE_KINDS).map((kind) => {
    const mine = records.filter(record => record.kind === kind)
    return { kind, count: mine.length, became: mine.filter(record => record.became).length, open: mine.filter(record => record.verdict === 'open' || record.verdict === 'worse').length }
  }).filter(entry => entry.count)
  return { total: records.length, pictures: new Set(records.map(record => record.picture)).size, kinds, ruleNext: kinds.filter(entry => entry.kind !== 'other' && entry.count >= 3 && entry.became === 0).map(entry => entry.kind) }
}
