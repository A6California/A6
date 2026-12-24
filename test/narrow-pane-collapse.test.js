import { describe, expect, it } from 'vitest'
import { newlyOpenedPane, planNarrowPaneCollapse } from '../src/lib/narrow-pane-collapse.js'

describe('narrow-pane-collapse', () => {
  it('leaves 0 or 1 open pane untouched', () => {
    const none = { sidebar: false, em: false, notes: false }
    expect(planNarrowPaneCollapse(none, none)).toEqual({ closeSidebar: false, closeEm: false, closeNotes: false })
    const onlyEm = { sidebar: false, em: true, notes: false }
    expect(planNarrowPaneCollapse(onlyEm, onlyEm)).toEqual({ closeSidebar: false, closeEm: false, closeNotes: false })
  })

  it('closes competing panes when resizing from wide to narrow with all 3 open', () => {
    const allOpen = { sidebar: true, em: true, notes: true }
    expect(planNarrowPaneCollapse(allOpen, allOpen, 'em')).toEqual({
      closeSidebar: true,
      closeEm: false,
      closeNotes: true,
    })
    expect(planNarrowPaneCollapse(allOpen, allOpen, 'notes')).toEqual({
      closeSidebar: true,
      closeEm: true,
      closeNotes: false,
    })
  })

  it('falls back to em > notes > sidebar on narrow mount with restored panes', () => {
    const sidebarAndEm = { sidebar: true, em: true, notes: false }
    expect(planNarrowPaneCollapse(sidebarAndEm, sidebarAndEm, null)).toEqual({
      closeSidebar: true,
      closeEm: false,
      closeNotes: false,
    })
    const sidebarAndNotes = { sidebar: true, em: false, notes: true }
    expect(planNarrowPaneCollapse(sidebarAndNotes, sidebarAndNotes, null)).toEqual({
      closeSidebar: true,
      closeEm: false,
      closeNotes: false,
    })
  })

  it('keeps the newly opened pane when switching between Em, Notes, and Sidebar while narrow', () => {
    // Em is open, user opens Notes -> Em closes
    expect(planNarrowPaneCollapse(
      { sidebar: false, em: true, notes: false },
      { sidebar: false, em: true, notes: true },
      'em',
    )).toEqual({ closeSidebar: false, closeEm: true, closeNotes: false })

    // Notes is open, user opens Em -> Notes closes
    expect(planNarrowPaneCollapse(
      { sidebar: false, em: false, notes: true },
      { sidebar: false, em: true, notes: true },
      'notes',
    )).toEqual({ closeSidebar: false, closeEm: false, closeNotes: true })

    // Em + Notes open, user opens Sidebar -> both right panes close
    expect(planNarrowPaneCollapse(
      { sidebar: false, em: true, notes: true },
      { sidebar: true, em: true, notes: true },
      'em',
    )).toEqual({ closeSidebar: false, closeEm: true, closeNotes: true })
  })

  it('detects which pane just opened', () => {
    expect(newlyOpenedPane(
      { sidebar: false, em: false, notes: false },
      { sidebar: false, em: false, notes: true },
    )).toBe('notes')
    expect(newlyOpenedPane(
      { sidebar: true, em: true, notes: true },
      { sidebar: true, em: true, notes: true },
    )).toBeNull()
  })
})
