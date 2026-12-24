/**
 * Writing in A6 behaves like writing anywhere else on a Mac.
 *
 * Electron draws the red squiggle but ships no right-click menu and no
 * Spelling items in Edit, so a misspelled word could not be fixed from the
 * keyboard (⌘; / ⌘:) or the mouse. These templates restore both. Plain data
 * in, menu templates out, so they can be tested without Electron.
 */

/**
 * Edit → Spelling and Grammar, with the standard Mac keys. The actions go to
 * the focused text view, which runs the system spell checker itself.
 * @param {(action: string) => void} sendAction  Menu.sendActionToFirstResponder
 */
export function spellingSubmenu(sendAction) {
  return {
    label: 'Spelling and Grammar',
    submenu: [
      { label: 'Show Spelling and Grammar', accelerator: 'Command+:', click: () => sendAction('showGuessPanel:') },
      { label: 'Check Document Now', accelerator: 'Command+;', click: () => sendAction('checkSpelling:') },
    ],
  }
}

/** The Edit menu: Electron's standard one, plus Spelling and Substitutions on a Mac. */
export function editMenuTemplate({ isMac, sendAction }) {
  if (!isMac) return { role: 'editMenu' }
  return {
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'pasteAndMatchStyle' },
      { role: 'delete' },
      { role: 'selectAll' },
      { type: 'separator' },
      spellingSubmenu(sendAction),
      {
        label: 'Substitutions',
        submenu: [
          { role: 'showSubstitutions' },
          { type: 'separator' },
          { role: 'toggleSmartQuotes' },
          { role: 'toggleSmartDashes' },
          { role: 'toggleTextReplacement' },
        ],
      },
      {
        label: 'Speech',
        submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }],
      },
    ],
  }
}

/**
 * Right-click menu for a text field or text editor, or null when the click
 * was not in editable text (the page shows its own menu there).
 *
 * @param {object} params  Electron `context-menu` params
 * @param {{ isMac: boolean, replace: (word: string) => void, learn: (word: string) => void, lookUp: () => void }} actions
 */
export function textContextMenuTemplate(params, { isMac, replace, learn, lookUp }) {
  if (!params?.isEditable) return null
  const flags = params.editFlags || {}
  const word = String(params.misspelledWord || '')
  const selection = String(params.selectionText || '').trim()
  const items = []

  if (word) {
    const guesses = (params.dictionarySuggestions || []).slice(0, 6)
    if (guesses.length) {
      for (const guess of guesses) items.push({ label: guess, click: () => replace(guess) })
    } else {
      items.push({ label: 'No Guesses Found', enabled: false })
    }
    items.push({ type: 'separator' })
    items.push({ label: 'Learn Spelling', click: () => learn(word) })
    items.push({ type: 'separator' })
  }

  const lookUpWord = selection || word
  if (isMac && lookUpWord) {
    const shown = lookUpWord.length > 24 ? `${lookUpWord.slice(0, 23)}…` : lookUpWord
    items.push({ label: `Look Up “${shown}”`, click: () => lookUp() })
    items.push({ type: 'separator' })
  }

  items.push(
    { role: 'cut', enabled: Boolean(flags.canCut) },
    { role: 'copy', enabled: Boolean(flags.canCopy) },
    { role: 'paste', enabled: Boolean(flags.canPaste) },
    { type: 'separator' },
    { role: 'selectAll', enabled: flags.canSelectAll !== false },
  )
  return items
}
