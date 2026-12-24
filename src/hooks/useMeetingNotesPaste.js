/**
 * Paste detection hook for meeting transcripts.
 *
 * Listens for paste events with >500 chars of text that looks like
 * meeting notes (speaker patterns, timestamps). Surfaces a prompt
 * in Em: "Break down as meeting notes?"
 */

import { useCallback, useEffect, useRef } from 'react'

const MIN_PASTE_LENGTH = 500
const SPEAKER_PATTERN = /^[A-Z][a-zA-Z\s.'-]{0,40}:\s/m
const VTT_PATTERN = /\d{2}:\d{2}:\d{2}\.\d{3}\s*-->/
const TIMESTAMP_SPEAKER = /^\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s+[A-Z]/m
const DEBOUNCE_MS = 2000

/**
 * Heuristically detect if pasted text is a meeting transcript.
 */
export function detectMeetingTranscript(text) {
  if (!text || typeof text !== 'string') return false
  if (text.length < MIN_PASTE_LENGTH) return false

  let score = 0

  if (VTT_PATTERN.test(text)) score += 3
  if (text.startsWith('WEBVTT')) score += 3

  const lines = text.split('\n').filter(l => l.trim())
  const speakerLines = lines.filter(l => SPEAKER_PATTERN.test(l) || TIMESTAMP_SPEAKER.test(l))
  const speakerRatio = speakerLines.length / lines.length
  if (speakerRatio > 0.3) score += 2
  if (speakerRatio > 0.5) score += 1

  if (TIMESTAMP_SPEAKER.test(text)) score += 1

  try {
    const parsed = JSON.parse(text)
    if (parsed.transcript || parsed.summary) score += 3
  } catch { /* not JSON */ }

  const uniqueSpeakers = new Set(
    speakerLines.map(l => l.match(/^([^:]+):/)?.[1]?.trim()).filter(Boolean)
  )
  if (uniqueSpeakers.size >= 2) score += 1

  return score >= 2
}

const EDITABLE_TARGET_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'

/**
 * True when a paste target or active element is a form/text-editing control
 * (Em composer, NotesPane editor, inputs) where pasting should stay local.
 */
export function isEditablePasteTarget(target) {
  if (!target) return false
  const el = target.nodeType === 1 ? target : target.parentElement
  if (!el) return false
  if (el.isContentEditable) return true
  return Boolean(el.closest?.(EDITABLE_TARGET_SELECTOR))
}

/**
 * React hook: listens for paste events and calls `onDetected` when
 * the pasted text looks like a meeting transcript.
 *
 * @param {{ onDetected: (text: string) => void, enabled?: boolean }} opts
 */
export function useMeetingNotesPaste({ onDetected, enabled = true }) {
  const lastPasteRef = useRef(0)

  const handlePaste = useCallback((e) => {
    if (!enabled) return
    if (isEditablePasteTarget(e.target) || isEditablePasteTarget(document.activeElement)) return
    const now = Date.now()
    if (now - lastPasteRef.current < DEBOUNCE_MS) return

    const text = e.clipboardData?.getData('text/plain') || ''
    if (detectMeetingTranscript(text)) {
      lastPasteRef.current = now
      onDetected(text)
    }
  }, [enabled, onDetected])

  useEffect(() => {
    if (!enabled) return
    document.addEventListener('paste', handlePaste)
    return () => document.removeEventListener('paste', handlePaste)
  }, [handlePaste, enabled])
}
