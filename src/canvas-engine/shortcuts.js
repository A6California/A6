/**
 * The canvas's keyboard shortcuts, in one place.
 *
 * TOOL_KEYS is the real map: CanvasRoot reads it to switch tools, and the
 * shortcut help reads it to list them, so the two cannot drift apart. The other
 * rows describe handlers that live next to what they act on (CanvasRoot,
 * NativeToolbar, the mind-map grammar in mindmap/keymap.js, AppLayout and
 * the Em panel). Change a key there and change its row here.
 */

/** Single letter → tool, with no modifier held and no text field focused. */
export const TOOL_KEYS = {
  v: 'select',
  h: 'hand',
  c: 'comment',
  d: 'draw',
  e: 'eraser',
  n: 'note',
  s: 'sticky',
  t: 'text',
  w: 'document',
  f: 'frame',
  a: 'arrow',
  m: 'mindmap',
}

const TOOL_LABELS = {
  select: 'Pointer (again: hand)',
  hand: 'Hand, to pan',
  comment: 'Comment',
  draw: 'Pen (again: highlighter, eraser)',
  eraser: 'Eraser',
  note: 'Card (again: sticky, document, text)',
  sticky: 'Sticky note',
  text: 'Text',
  document: 'Document',
  frame: 'Frame',
  arrow: 'Connector',
  mindmap: 'Mind map',
}

/** True on macOS / iPadOS / iOS platforms. */
export function isMacPlatform(platform = typeof navigator !== 'undefined' ? navigator.platform : '') {
  return /Mac|iPhone|iPad/i.test(platform)
}

/** ⌘ on a Mac, Ctrl+ elsewhere. */
export function modifierLabel(platform = typeof navigator !== 'undefined' ? navigator.platform : '') {
  return isMacPlatform(platform) ? '⌘' : 'Ctrl+'
}

/** ⇧ on a Mac, Shift+ elsewhere. */
export function shiftLabel(platform = typeof navigator !== 'undefined' ? navigator.platform : '') {
  return isMacPlatform(platform) ? '⇧' : 'Shift+'
}

/** ⌥ on a Mac, Alt+ elsewhere. */
export function altLabel(platform = typeof navigator !== 'undefined' ? navigator.platform : '') {
  return isMacPlatform(platform) ? '⌥' : 'Alt+'
}

/** The groups the help dialog shows: { title, rows: [{ keys, label }] }. */
export function shortcutGroups(mod = modifierLabel()) {
  const isMac = mod === '⌘'
  const shift = isMac ? '⇧' : 'Shift+'
  const alt = isMac ? '⌥' : 'Alt+'
  const tools = Object.entries(TOOL_KEYS).map(([key, tool]) => ({ keys: key.toUpperCase(), label: TOOL_LABELS[tool] }))
  return [
    { title: 'Tools', rows: tools },
    {
      title: 'Edit',
      rows: [
        { keys: `${mod}Z`, label: 'Undo' },
        { keys: `${shift}${mod}Z`, label: 'Redo' },
        { keys: `${mod}C / ${mod}V`, label: 'Copy / paste' },
        { keys: `${shift}${mod}C`, label: 'Copy as image' },
        { keys: `${shift}${mod}T`, label: 'Copy as text' },
        { keys: `${mod}D`, label: 'Duplicate' },
        { keys: `${alt} drag`, label: 'Duplicate while dragging' },
        { keys: `${mod}G / ${shift}${mod}G`, label: 'Group / ungroup' },
        { keys: `${mod}A`, label: 'Select all' },
        { keys: 'Delete', label: 'Delete selected' },
        { keys: 'Esc', label: 'Stop editing, or deselect' },
        { keys: '← ↑ → ↓', label: `Nudge selected (${shift} for 10×)` },
      ],
    },
    {
      title: 'View',
      rows: [
        { keys: `${shift}1`, label: 'Zoom to fit everything' },
        { keys: `${shift}2`, label: 'Zoom to selection' },
        { keys: `${shift}3`, label: 'Zoom to 100%' },
        { keys: `${mod}+ / ${mod}−`, label: 'Zoom in / out' },
        { keys: `${mod}0`, label: 'Fit everything' },
        { keys: `${shift}${mod}0`, label: 'Reset view to 100% origin' },
        { keys: 'Space + drag', label: 'Pan' },
        { keys: `${shift}G`, label: 'Cycle the grid' },
        { keys: 'Tab', label: 'Next frame' },
        { keys: `${shift}Tab`, label: 'Previous frame' },
      ],
    },
    {
      title: 'Mind map',
      rows: [
        { keys: 'Tab', label: 'Add a child and edit it (while typing: finish the label)' },
        { keys: 'Enter', label: 'Add a sibling' },
        { keys: `${shift}Tab`, label: 'Move up a level' },
        { keys: 'Arrows', label: 'Move between ideas' },
        { keys: `${mod}.`, label: 'Collapse or expand' },
      ],
    },
    {
      title: 'Selected shapes',
      rows: [
        { keys: `${alt}, / ${alt}.`, label: 'Previous / next colour' },
        { keys: `${alt}[ / ${alt}]`, label: 'Smaller / larger' },
        { keys: `${alt}/`, label: 'Text alignment' },
        { keys: `${alt}F`, label: 'Text font' },
      ],
    },
    {
      title: 'App',
      rows: [
        { keys: `${mod}K`, label: 'Switch board' },
        { keys: `${mod}\\`, label: 'Quiet mode (hide or show both sidebars)' },
        { keys: `${shift}${mod}\\`, label: 'Show or hide sidebar' },
        { keys: `${mod}J`, label: 'Show or hide Notes' },
        { keys: `${alt}${mod}J`, label: 'Flip Notes side' },
        { keys: `${shift}${mod}J`, label: 'Notes focus mode' },
        { keys: `${shift}${mod}N`, label: 'New note' },
        { keys: `${mod}/`, label: 'Show or hide Em' },
        { keys: `${shift}${mod}E`, label: 'Talk with Em (voice)' },
        { keys: `${mod}B`, label: 'Put text picked in Em’s reply on the board' },
        { keys: `${mod}L`, label: 'Reply to text picked in Em’s reply' },
        { keys: `${shift}${mod}M`, label: 'Mute or unmute voice' },
        { keys: `${mod},`, label: 'Settings' },
        { keys: '?', label: 'This list' },
      ],
    },
  ]
}
