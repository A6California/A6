/** Keys that differ between a Mac and other systems. */

export const isMac = process.platform === 'darwin'

/** Move the caret to the end of the text being edited: ⌘↓ on a Mac, Ctrl+End elsewhere. */
export const caretToEnd = (page) => page.keyboard.press(isMac ? 'Meta+ArrowDown' : 'Control+End')

/** Move the caret to the start of its line: ⌘← on a Mac, Home elsewhere. */
export const caretToLineStart = (page) => page.keyboard.press(isMac ? 'Meta+ArrowLeft' : 'Home')

/** Extend the selection to the end of the caret's line: ⇧⌘→ on a Mac, Shift+End elsewhere. */
export const selectToLineEnd = (page) => page.keyboard.press(isMac ? 'Shift+Meta+ArrowRight' : 'Shift+End')
