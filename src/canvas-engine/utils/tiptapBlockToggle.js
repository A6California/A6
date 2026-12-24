/**
 * Shared TipTap exclusive block-type switching (lists and blockquotes).
 *
 * Used by both the canvas floating text toolbar and the docked Notes pane
 * toolbar so switching between bulleted, numbered, to-do, and quote blocks
 * behaves identically on every writing surface.
 */

export const BLOCK_TOGGLE_COMMANDS = Object.freeze({
  bulletList: 'toggleBulletList',
  orderedList: 'toggleOrderedList',
  taskList: 'toggleTaskList',
  blockquote: 'toggleBlockquote',
})

export const ALL_EXCLUSIVE_BLOCKS = Object.freeze(Object.keys(BLOCK_TOGGLE_COMMANDS))
export const INLINE_LIST_BLOCKS = Object.freeze(['bulletList', 'orderedList', 'taskList'])

/**
 * Toggle a block type on a TipTap editor, turning off any competing block
 * types in `blocks` first so one list/quote replaces another cleanly.
 */
export function toggleExclusiveBlock(editor, name, blocks = ALL_EXCLUSIVE_BLOCKS) {
  const command = BLOCK_TOGGLE_COMMANDS[name]
  if (!editor || !command) return
  const chain = editor.chain().focus()
  if (!editor.isActive(name)) {
    for (const other of blocks) {
      if (other !== name && editor.isActive(other)) {
        const otherCmd = BLOCK_TOGGLE_COMMANDS[other]
        if (otherCmd) chain[otherCmd]()
      }
    }
  }
  chain[command]().run()
}
