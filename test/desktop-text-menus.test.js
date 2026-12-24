import { describe, expect, it } from 'vitest'
import { editMenuTemplate, spellingSubmenu, textContextMenuTemplate } from '../src/desktop/text-menus.js'

const noop = () => {}
const actions = (log = []) => ({
  isMac: true,
  replace: (w) => log.push(['replace', w]),
  learn: (w) => log.push(['learn', w]),
  lookUp: () => log.push(['lookUp']),
})
const editable = { isEditable: true, editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true } }

describe('desktop text menus', () => {
  it('leaves non-text right-clicks to the page’s own menu', () => {
    expect(textContextMenuTemplate({ isEditable: false }, actions())).toBeNull()
    expect(textContextMenuTemplate(null, actions())).toBeNull()
  })

  it('offers spelling guesses first, and picking one replaces the word', () => {
    const log = []
    const menu = textContextMenuTemplate({ ...editable, misspelledWord: 'recilliance', dictionarySuggestions: ['resilience', 'resiliency'] }, actions(log))
    expect(menu.slice(0, 2).map((i) => i.label)).toEqual(['resilience', 'resiliency'])
    menu[0].click()
    menu.find((i) => i.label === 'Learn Spelling').click()
    expect(log).toEqual([['replace', 'resilience'], ['learn', 'recilliance']])
    expect(menu.find((i) => i.label?.startsWith('Look Up'))).toBeTruthy()
    expect(menu.map((i) => i.role).filter(Boolean)).toEqual(['cut', 'copy', 'paste', 'selectAll'])
  })

  it('says so when the checker has no guesses', () => {
    const menu = textContextMenuTemplate({ ...editable, misspelledWord: 'xqzv', dictionarySuggestions: [] }, actions())
    expect(menu[0]).toMatchObject({ label: 'No Guesses Found', enabled: false })
  })

  it('shows plain editing items when the word is spelled right', () => {
    const menu = textContextMenuTemplate({ ...editable, editFlags: { canCopy: false, canCut: false, canPaste: true } }, actions())
    expect(menu.find((i) => i.label === 'Learn Spelling')).toBeUndefined()
    expect(menu.find((i) => i.role === 'copy').enabled).toBe(false)
    expect(menu.find((i) => i.role === 'paste').enabled).toBe(true)
  })

  it('binds ⌘; and ⌘: to the system spell checker on a Mac', () => {
    const sent = []
    const spelling = spellingSubmenu((a) => sent.push(a))
    for (const item of spelling.submenu) item.click()
    expect(spelling.submenu.map((i) => i.accelerator)).toEqual(['Command+:', 'Command+;'])
    expect(sent).toEqual(['showGuessPanel:', 'checkSpelling:'])
    const edit = editMenuTemplate({ isMac: true, sendAction: noop })
    expect(edit.submenu.some((i) => i.label === 'Spelling and Grammar')).toBe(true)
    expect(editMenuTemplate({ isMac: false, sendAction: noop })).toEqual({ role: 'editMenu' })
  })
})
