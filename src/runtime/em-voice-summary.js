/**
 * Concise call-end summary and continuity gist builder for Voice Em.
 * Uses the person's connected Em model (via OpenRouter, ChatGPT plan/OpenAI key,
 * or local endpoint) and falls back cleanly to a deterministic summary offline.
 */
import { runPlanResponse } from './byok/chatgpt-responses.js'
import { completeOpenAiCompatible, resolveLocalLlmTarget } from './openaiCompatible.js'

const MAX_INPUT_TURNS = 40
const HEAD_TURNS = 10
const TAIL_TURNS = 30
const SUMMARY_TIMEOUT_MS = 12_000
const MAX_TURN_CHARS = 320
const MAX_BULLETS = 5
const MAX_GIST_CHARS = 220

function cleanText(raw, limit = MAX_TURN_CHARS) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text
}

function normalizeTurns(rawTurns = []) {
  const filtered = (Array.isArray(rawTurns) ? rawTurns : [])
    .filter((t) => t && (t.role === 'user' || t.role === 'assistant') && typeof t.text === 'string' && t.text.trim())
    .map((t) => ({ role: t.role, text: cleanText(t.text) }))
  if (filtered.length <= MAX_INPUT_TURNS) return filtered
  return [...filtered.slice(0, HEAD_TURNS), ...filtered.slice(-TAIL_TURNS)]
}

function formatSummaryMarkdown(title, bullets = []) {
  const lines = [`### ${title || 'Voice call summary'}`]
  for (const bullet of bullets) lines.push(`- ${bullet}`)
  return lines.join('\n')
}

function fallbackTitle(boardTitle, turns) {
  const cleanBoard = String(boardTitle || '').trim()
  if (cleanBoard) return `Voice notes — ${cleanBoard}`
  const firstUser = turns.find((t) => t.role === 'user')?.text || ''
  if (!firstUser) return 'Voice call notes'
  const words = firstUser.split(/\s+/).slice(0, 6).join(' ')
  return cleanText(words, 52)
}

function extractFallbackBullets(turns) {
  const userLines = turns.filter((t) => t.role === 'user').map((t) => cleanText(t.text, 140))
  const emLines = turns.filter((t) => t.role === 'assistant').map((t) => cleanText(t.text, 140))
  const picked = []
  if (userLines.length) picked.push(`Discussed: ${userLines[0]}`)
  for (const line of userLines.slice(1, 3)) picked.push(line)
  if (emLines.length) picked.push(`Em noted: ${emLines.at(-1)}`)
  return picked.slice(0, MAX_BULLETS)
}

/** Deterministic offline summary when no model is available or the LLM call fails. */
export function buildFallbackVoiceSummary({ boardTitle = '', turns = [] } = {}) {
  const clean = normalizeTurns(turns)
  const title = fallbackTitle(boardTitle, clean)
  const bullets = extractFallbackBullets(clean)
  const gist = cleanText(bullets.join(' · '), MAX_GIST_CHARS)
  return {
    title,
    bullets,
    gist,
    markdown: formatSummaryMarkdown(title, bullets),
    source: 'fallback',
  }
}

function buildSummaryPrompt({ boardTitle, boardsVisited, turns }) {
  const transcript = turns.map((t) => `${t.role === 'user' ? 'User' : 'Em'}: ${t.text}`).join('\n')
  const place = boardTitle ? `Board: ${boardTitle}` : 'Location: Home Desk'
  const visited = Array.isArray(boardsVisited) && boardsVisited.length
    ? `\nBoards visited: ${boardsVisited.slice(0, 6).join(', ')}`
    : ''
  return [
    'Summarize this short spoken studio conversation into crisp notes for the creator.',
    'Return ONLY valid JSON with keys: "title" (3-6 words), "bullets" (2-5 short concrete points capturing decisions, ideas, and open threads; skip greetings/filler), and "gist" (one sentence under 180 chars so Em remembers the outcome later).',
    `${place}${visited}`,
    'Transcript:',
    transcript,
  ].join('\n\n')
}

function parseJsonSummary(rawText) {
  const text = String(rawText || '').trim()
  if (!text) return null
  const match = text.match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    const parsed = JSON.parse(match[0])
    const title = cleanText(parsed?.title, 72)
    const bullets = (Array.isArray(parsed?.bullets) ? parsed.bullets : [])
      .map((item) => cleanText(item, 180))
      .filter(Boolean)
      .slice(0, MAX_BULLETS)
    const gist = cleanText(parsed?.gist || bullets.join(' · '), MAX_GIST_CHARS)
    if (!bullets.length && !gist) return null
    const finalTitle = title || 'Voice call summary'
    return {
      title: finalTitle,
      bullets: bullets.length ? bullets : [gist],
      gist,
      markdown: formatSummaryMarkdown(finalTitle, bullets.length ? bullets : [gist]),
      source: 'llm',
    }
  } catch {
    return null
  }
}

async function requestSummaryText(target, prompt, ctx) {
  if (typeof ctx.voiceSummaryLlm === 'function') {
    return ctx.voiceSummaryLlm({ target, prompt })
  }
  const messages = [
    { role: 'system', content: 'You write terse, accurate JSON summaries. No markdown fences.' },
    { role: 'user', content: prompt },
  ]
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('Summary request timed out.')), ctx.voiceSummaryTimeoutMs || SUMMARY_TIMEOUT_MS)
  try {
    if (target.kind === 'chatgpt') {
      let out = ''
      await runPlanResponse({
        accessToken: target.apiKey,
        body: { model: target.model, input: [{ role: 'user', content: prompt }], instructions: messages[0].content, stream: true },
        signal: controller.signal,
        onContent: (chunk) => { out += chunk },
        fetchImpl: ctx.voiceSummaryFetch || fetch,
      })
      return out
    }
    if (target.kind === 'openrouter' || target.kind === 'openai-compatible') {
      const res = await completeOpenAiCompatible({
        url: target.url,
        apiKey: target.apiKey,
        model: target.model,
        messages,
        signal: controller.signal,
      })
      return res.content || ''
    }
    return ''
  } finally {
    clearTimeout(timer)
  }
}

/** Generate a call-end summary using the connected Em model, falling back offline if needed. */
export async function generateVoiceCallSummary({ keys = {}, boardTitle = '', boardsVisited = [], turns = [], ctx = {} } = {}) {
  const cleanTurns = normalizeTurns(turns)
  if (!cleanTurns.length) return null
  const target = resolveLocalLlmTarget(keys, ctx.env || process.env)
  if (target.kind === 'none' && typeof ctx.voiceSummaryLlm !== 'function') {
    return buildFallbackVoiceSummary({ boardTitle, turns: cleanTurns })
  }
  const prompt = buildSummaryPrompt({ boardTitle, boardsVisited, turns: cleanTurns })
  try {
    const raw = await requestSummaryText(target, prompt, ctx)
    return parseJsonSummary(raw) || buildFallbackVoiceSummary({ boardTitle, turns: cleanTurns })
  } catch {
    return buildFallbackVoiceSummary({ boardTitle, turns: cleanTurns })
  }
}
