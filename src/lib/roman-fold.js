/**
 * Canonical Roman A6 wordmark and A4 → A5 → A6 fold geometry.
 *
 * Pure data and math (zero DOM/React), shared by the app opening reveal
 * and the quiet lower-left sidebar brand mark.
 */
import { isBenchPath } from './welcome-card.js'

export const OPENING_PLAYED_KEY = 'a6:opening-played'
export const PLAY_OPENING_EVENT = 'a6:play-opening'

export const OPENING_FOLD_MS = 1680
export const OPENING_HOLD_MS = 260
export const OPENING_FADE_MS = 280
export const SIDEBAR_FOLD_MS = 1480

export const ROMAN_VIEWBOX = '0 -4 174 108'
export const ROMAN_WIDTH = 173

export const ROMAN_A =
  'M0 100V94L9 92L45 0H57L94 92L103 94V100H62V94L72 92L64.5 73H28.5L21 92L32 94V100ZM32 64H61L46.5 26Z'
export const ROMAN_FOUR =
  'M99 76V68L148 0H160V66H174V76H160V92L171 94V100H128V94L140 92V76ZM111 66H140V26Z'
export const ROMAN_FIVE =
  'M111 0H169L165 17H117L114 38C120 36 126 35 133 35C157 35 172 47 172 66C172 87 155 102 132 102C114 102 101 94 101 84C101 78 105 74 111 74C117 74 120 78 121 84C122 91 126 94 134 94C145 94 152 84 152 69C152 52 142 45 127 45C120 45 114 46 107 49L104 47Z'
export const ROMAN_SIX =
  'M158 -2L160 6C136 11 123 26 120.5 48C126 41 134 37 144 37C161 37 173 49 173 67C173 87 157 102 136 102C113 102 100 85 100 61C100 26 123 2 158 -2ZM120 63C120 82 126 94 137 94C147 94 153 84 153 69C153 54 147 46 137 46C130 46 124 50 120 57Z'

const clamp = (value) => Math.min(1, Math.max(0, value))
const phase = (time, start, end) => clamp((time - start) / (end - start))
const ease = (value) => value * value * (3 - 2 * value)

const HORIZONTAL_FIRST = { x: 88, y: -4, width: 90, height: 54 }
const HORIZONTAL_SECOND = { x: 88, y: 50, width: 90, height: 54 }
const VERTICAL_FIRST = { x: 88, y: -4, width: 46, height: 108 }
const VERTICAL_SECOND = { x: 134, y: -4, width: 44, height: 108 }

function foldTurn(from, to, amount, vertical) {
  if (amount <= 0) return { kind: 'static', digit: from }
  if (amount >= 1) return { kind: 'static', digit: to }
  const cosine = Math.cos(Math.PI * ease(amount))
  const scale = Math.abs(cosine)
  const firstRect = vertical ? VERTICAL_FIRST : HORIZONTAL_FIRST
  const secondRect = vertical ? VERTICAL_SECOND : HORIZONTAL_SECOND
  const showFirst = cosine > 0
  return {
    kind: 'turn',
    vertical,
    firstRect,
    secondRect,
    firstDigit: to,
    secondDigit: from,
    leafRect: showFirst ? firstRect : secondRect,
    leafDigit: showFirst ? from : to,
    leafOpacity: Number((0.48 + 0.52 * scale).toFixed(4)),
    axisTransform: vertical
      ? `translate(134 0) scale(${scale.toFixed(5)} 1) translate(-134 0)`
      : `translate(0 50) scale(1 ${scale.toFixed(5)}) translate(0 -50)`,
  }
}

/**
 * Compute the exact Roman Fold state for normalized progress `t ∈ [0, 1]`:
 *   0.00..0.50: horizontal fold A4 → A5
 *   0.50..1.00: vertical fold A5 → A6
 */
export function romanFoldFrame(progress = 1) {
  const t = clamp(Number(progress))
  if (t < 0.5) return foldTurn(ROMAN_FOUR, ROMAN_FIVE, phase(t, 0.105, 0.415), false)
  return foldTurn(ROMAN_FIVE, ROMAN_SIX, phase(t, 0.50, 0.865), true)
}

export function readOpeningPlayed(storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null) {
  try {
    return storage?.getItem(OPENING_PLAYED_KEY) === '1'
  } catch {
    return false
  }
}

export function writeOpeningPlayed(storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null) {
  try {
    storage?.setItem(OPENING_PLAYED_KEY, '1')
    return true
  } catch {
    return false
  }
}

/**
 * Decide whether to play the full-screen Roman Fold opening reveal on app mount.
 *
 * Stays quiet on /canvas-bench, once already played in this session, when
 * prefers-reduced-motion is set, or in automated runs unless opted in.
 */
export function shouldPlayOpeningSplash({
  played = false,
  pathname = '',
  reducedMotion = false,
  automated = false,
  allowAutomated = false,
} = {}) {
  if (played || reducedMotion) return false
  if (isBenchPath(pathname)) return false
  if (automated && !allowAutomated) return false
  return true
}
