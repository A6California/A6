import { useEffect } from 'react'
import { create } from 'zustand'
import { isA6DesktopApp } from '../lib/desktop-shell.js'
import { dictationApi } from './api.js'
import { micErrorMessage, startCapture } from './capture.js'
import { focusedTarget, isLive, onTargetGone, oneParagraph, ops } from './targets.js'

/** Right ⌥ must be held this long before it counts as talk, so ⌥ chords still type. */
export const HOLD_MS = 200
const NOTICE_MS = 4000
export const NO_TARGET = 'Click into a note, sticky, text box, or Em first.'

/**
 * One dictation for the whole app. Phases:
 * idle → consent (no model yet) → downloading → idle (ready)
 * idle → starting → listening → finishing → idle, or error / rescue.
 * The target is locked when a run starts and kept through cleanup; if it
 * closes first, the words wait in a rescue card instead of landing elsewhere.
 */
export const useDictation = create(() => ({
  status: null,
  phase: 'idle',
  error: '',
  notice: '',
  level: 0,
  hold: false,
  target: null,
  live: null,
  last: null,
  rescued: '',
}))

const set = (patch) => useDictation.setState(patch)
const get = () => useDictation.getState()

export function dictationAvailable(state = get()) {
  return isA6DesktopApp() && state.status?.enabled === true
}

let run = null
let sessionSeq = 0
let downloadTimer = null
let noticeTimer = null

async function refresh() {
  const status = await dictationApi.status()
  set({ status })
  return status
}

function showNotice(notice, { fade = false } = {}) {
  clearTimeout(noticeTimer)
  set({ notice })
  if (fade) noticeTimer = setTimeout(() => { if (get().notice === notice) set({ notice: '' }) }, NOTICE_MS)
}

function pollDownload() {
  clearInterval(downloadTimer)
  downloadTimer = setInterval(async () => {
    const next = await refresh().catch(() => null)
    if (!next) return
    if (get().phase !== 'downloading') {
      clearInterval(downloadTimer)
      return
    }
    const state = next.model?.state
    if (state === 'downloading') return
    clearInterval(downloadTimer)
    if (state === 'ready') {
      set({ phase: 'idle' })
      showNotice('Speech model ready. Click the mic or hold Right ⌥ to dictate.')
    } else if (state === 'error') {
      set({ phase: 'error', error: next.model.error || 'The download stopped.' })
    } else {
      set({ phase: 'idle' })
    }
  }, 400)
}

async function teardown(r) {
  r.dead = true
  if (run === r) run = null
  set({ hold: false, level: 0, live: null })
  await r.capture?.stop().catch(() => {})
  if (!r.ghostCleared) ops(r.target).clear(r.target)
}

async function fail(r, err) {
  if (r.dead) return
  await teardown(r)
  if (r.id) dictationApi.cancel(r.id)
  if (r.seq !== sessionSeq) return
  set({ target: null })
  if (err?.code === 'model-missing') {
    await refresh().catch(() => {})
    if (r.seq === sessionSeq) set({ phase: 'consent' })
    return
  }
  const named = err?.name && err.name !== 'Error' && err.name !== 'DictationApiError'
  set({ phase: 'error', error: named ? micErrorMessage(err) : err?.message || String(err) })
}

/** Starts dictating into `target`. With no target, says so and listens to nothing. */
export async function start(target) {
  if (run) return
  if (!target) {
    set({ hold: false })
    showNotice(NO_TARGET, { fade: true })
    return
  }
  const r = { id: null, capture: null, queue: Promise.resolve(), dead: false, stopping: false, seq: (sessionSeq += 1), target }
  let ready
  r.ready = new Promise((resolve) => { ready = resolve })
  run = r
  clearTimeout(noticeTimer)
  set({ error: '', notice: '', rescued: '', last: null, live: null, target })
  try {
    const status = await refresh().catch(() => null)
    const state = status?.model?.state
    if (state !== 'ready') {
      r.dead = true
      run = null
      set({ hold: false, target: null, phase: state === 'downloading' ? 'downloading' : 'consent' })
      if (state === 'downloading') pollDownload()
      return
    }
    if (r.dead) return
    set({ phase: 'starting' })
    ops(target).begin(target)
    const session = await dictationApi.start()
    r.id = session.id
    if (r.dead) { dictationApi.cancel(r.id); return }
    const capture = await startCapture({
      onChunk: (pcm, level) => {
        if (r.dead) return
        set({ level })
        r.queue = r.queue
          .then(() => (r.dead ? null : dictationApi.push(r.id, pcm)))
          .then((snap) => {
            if (!snap || r.dead) return
            ops(target).update(target, snap)
            set({ live: { text: snap.text || '', partial: snap.partial || '' } })
          })
          .catch((err) => fail(r, err))
      },
    })
    r.capture = capture
    if (r.dead) { await capture.stop(); return }
    set({ phase: 'listening' })
  } catch (err) {
    await fail(r, err)
  } finally {
    ready()
  }
}

async function commitTranscript(r, text) {
  const target = r.target
  if (isLive(target)) ops(target).update(target, { text, partial: '' })
  const cleaned = await dictationApi.cleanup(text).catch(() => ({ text, raw: text, via: 'off' }))
  if (r.dead) return
  run = null
  r.dead = true
  set({ hold: false, level: 0, live: null })
  const finalText = cleaned.text || text
  if (!isLive(target)) {
    ops(target).clear(target)
    set({ phase: 'rescue', target: null, rescued: finalText })
    return
  }
  const fit = target.oneParagraph ? oneParagraph : (s) => s
  r.ghostCleared = true
  await ops(target).insert(target, { raw: fit(text), cleaned: fit(finalText), via: cleaned.via })
  if (r.seq === sessionSeq && (run === null || run === r)) {
    set({ phase: 'idle', target: null, last: target })
  }
}

async function handleStopError(r, err) {
  if (r.dead && run !== r && r.seq === sessionSeq && get().phase === 'finishing') {
    set({ phase: 'error', target: null, error: err?.message || String(err) })
    return
  }
  await fail(r, err)
}

/** Stops listening, tidies the words, and writes them into the locked target. */
export async function stop() {
  const r = run
  if (!r || r.stopping || get().phase === 'finishing') return
  r.stopping = true
  await r.ready
  if (r.dead || run !== r) return
  set({ phase: 'finishing', hold: false, level: 0 })
  try {
    await r.capture?.stop()
    await r.queue
    if (r.dead) return
    const { text } = await dictationApi.stop(r.id)
    if (r.dead) return
    if (!text.trim()) {
      await teardown(r)
      if (r.seq === sessionSeq) {
        set({ phase: 'idle', target: null })
        showNotice('Didn’t catch any words.', { fade: true })
      }
      return
    }
    await commitTranscript(r, text)
  } catch (err) {
    await handleStopError(r, err)
  }
}

export async function cancel() {
  const r = run
  if (!r) return
  await teardown(r)
  if (r.id) dictationApi.cancel(r.id)
  if (r.seq === sessionSeq) set({ phase: 'idle', target: null })
}

/** The mic button: start into `target` (or the focused surface), or stop. */
export function toggle(target) {
  const { phase } = get()
  if (phase === 'listening' || phase === 'starting') return stop()
  if (phase === 'consent' || phase === 'error' || phase === 'rescue') { dismiss(); return undefined }
  if (phase === 'finishing' || phase === 'downloading') return undefined
  return start(target || focusedTarget())
}

export async function download() {
  set({ error: '' })
  try {
    set({ status: await dictationApi.download(), phase: 'downloading' })
    pollDownload()
  } catch (err) {
    set({ phase: 'error', error: err.message })
  }
}

export async function cancelDownload() {
  clearInterval(downloadTimer)
  const status = await dictationApi.cancelDownload().catch(() => get().status)
  set({ status, phase: 'idle' })
}

export function dismiss() {
  clearTimeout(noticeTimer)
  const { phase } = get()
  set({ error: '', notice: '', rescued: '' })
  if (phase === 'consent' || phase === 'error' || phase === 'rescue') set({ phase: 'idle' })
}

/** True while a run is writing into this editor, so its surface keeps it open. */
export function isDictatingInto(editor) {
  return Boolean(run && !run.dead && run.target.editor === editor)
}

/** Loads dictation status once the app shell mounts (Mac app only). */
export function useDictationStatus() {
  useEffect(() => {
    if (isA6DesktopApp() && !get().status) refresh().catch(() => set({ status: null }))
  }, [])
}

onTargetGone((target) => {
  if (run && run.target === target && !run.dead && get().phase !== 'finishing') stop()
  if (get().last === target) set({ last: null })
})

function isDismissibleState(state = get()) {
  return state.phase === 'consent' || state.phase === 'error' || state.phase === 'rescue' || Boolean(state.notice)
}

function handleEscape(event, keys) {
  if (run) {
    event.preventDefault()
    event.stopImmediatePropagation()
    keys.holding = false
    stop()
    return true
  }
  if (get().phase === 'finishing') {
    event.preventDefault()
    event.stopImmediatePropagation()
    return true
  }
  if (isDismissibleState()) {
    event.preventDefault()
    event.stopImmediatePropagation()
    dismiss()
    return true
  }
  return false
}

// Right ⌥ push-to-talk and Esc, for whichever surface has focus. Window
// capture, registered at import, so these run before the canvas's own keys:
// Esc stops dictation instead of ending the shape edit underneath.
function installKeys() {
  const keys = { timer: null, holding: false }
  const clearTimer = () => { clearTimeout(keys.timer); keys.timer = null }
  window.addEventListener('keydown', (event) => {
    if (!dictationAvailable()) return
    if (event.code === 'AltRight' && !event.repeat && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      if (get().phase !== 'idle' || run) return
      clearTimer()
      keys.timer = setTimeout(() => {
        keys.timer = null
        const target = focusedTarget()
        if (!target) { showNotice(NO_TARGET, { fade: true }); return }
        keys.holding = true
        set({ hold: true })
        start(target)
      }, HOLD_MS)
      return
    }
    if (event.code === 'AltRight') return
    clearTimer()
    if (event.key === 'Escape' && handleEscape(event, keys)) return
    if (keys.holding && event.altKey) {
      keys.holding = false
      cancel()
    }
  }, true)
  window.addEventListener('keyup', (event) => {
    if (event.code !== 'AltRight') return
    clearTimer()
    if (keys.holding) {
      keys.holding = false
      stop()
    }
  }, true)
  window.addEventListener('blur', () => {
    clearTimer()
    if (keys.holding) { keys.holding = false; stop() }
  })
  window.addEventListener('pointerdown', () => {
    clearTimer()
    if (get().notice === NO_TARGET) dismiss()
  }, true)
}

if (typeof window !== 'undefined' && isA6DesktopApp()) installKeys()
