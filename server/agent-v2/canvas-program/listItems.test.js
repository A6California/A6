import { describe, expect, it } from 'vitest'
import {
  coerceProgramContent,
  coerceTrayItems,
  extractItemsFromShape,
  extractListItems,
  parseFontSize,
  resolveListSourceShape,
} from './listItems.js'

const AUG_PTO_TASKS = [
  'Read book',
  'Go to doctor',
  'Clean garage abit',
  'Drive kiddos to school',
  'Buy groceries',
  'Call dentist',
  'Pack lunch',
  'Walk the dog',
  'Pay bills',
  'Water plants',
  'Reply to Dana',
  'Fix bike tire',
  'Order gifts',
  'Wash car',
  'Book flights',
  'Print forms',
  'Mend jacket',
  'Backup photos',
  'Write postcard',
]

function taskListHtml(title, items) {
  const rows = items.map((text) => (
    `<li data-type="taskItem" data-checked="false">`
    + `<label><input type="checkbox" /><span></span></label>`
    + `<div><p>${text}</p></div></li>`
  )).join('')
  return `<h2>${title}</h2><ul data-type="taskList">${rows}</ul>`
}

describe('extractListItems', () => {
  it('splits a TipTap task list into one item per row', () => {
    expect(extractListItems(taskListHtml('Aug PTO', AUG_PTO_TASKS))).toEqual(AUG_PTO_TASKS)
  })

  it('splits markdown and numbered lists', () => {
    expect(extractListItems('- Read book\n- Go to doctor\n- Pack lunch')).toEqual([
      'Read book',
      'Go to doctor',
      'Pack lunch',
    ])
    expect(extractListItems('1. Read book\n2. Go to doctor')).toEqual([
      'Read book',
      'Go to doctor',
    ])
  })

  it('parses a JSON array literal', () => {
    expect(extractListItems(JSON.stringify(['Read book', 'Go to doctor']))).toEqual([
      'Read book',
      'Go to doctor',
    ])
  })

  it('keeps a single non-list string intact', () => {
    expect(extractListItems('Drive kiddos to school')).toEqual(['Drive kiddos to school'])
  })
})

describe('coerceProgramContent', () => {
  it('coerces a checklist HTML string into a flat array', () => {
    expect(coerceProgramContent(taskListHtml('Aug PTO', AUG_PTO_TASKS.slice(0, 3)))).toEqual([
      'Read book',
      'Go to doctor',
      'Clean garage abit',
    ])
  })

  it('coerces a title-keyed string map into string arrays', () => {
    expect(coerceProgramContent({
      'Aug PTO': '- Read book\n- Go to doctor\n- Pack lunch',
    })).toEqual({
      'Aug PTO': ['Read book', 'Go to doctor', 'Pack lunch'],
    })
  })
})

describe('coerceTrayItems', () => {
  it('expands a dumped checklist string into note items', () => {
    const items = coerceTrayItems('- Read book\n- Go to doctor\n- Pack lunch')
    expect(items).toEqual([
      { kind: 'note', text: 'Read book' },
      { kind: 'note', text: 'Go to doctor' },
      { kind: 'note', text: 'Pack lunch' },
    ])
  })

  it('expands a single item that is itself a 3+ row list', () => {
    const items = coerceTrayItems([{ kind: 'note', text: AUG_PTO_TASKS.join('\n') }])
    expect(items).toHaveLength(19)
    expect(items[0]).toMatchObject({ kind: 'note', text: 'Read book' })
    expect(items[18]).toMatchObject({ kind: 'note', text: 'Write postcard' })
  })

  it('keeps a heading off a marked list but keeps the first unmarked todo', () => {
    expect(extractListItems('Aug PTO\n- Read book\n- Go to doctor')).toEqual([
      'Read book',
      'Go to doctor',
    ])
    expect(extractListItems(AUG_PTO_TASKS.join('\n'))).toEqual(AUG_PTO_TASKS)
  })
})

describe('from-shape extraction', () => {
  it('reads the full checklist off a selected card', () => {
    const shape = {
      id: 'note:aug-pto',
      type: 'note',
      props: {
        variant: 'card',
        htmlContent: taskListHtml('Aug PTO', AUG_PTO_TASKS),
        content: 'Aug PTO',
      },
    }
    expect(extractItemsFromShape(shape)).toEqual(AUG_PTO_TASKS)
    expect(resolveListSourceShape({}, {
      shapes: { 'note:aug-pto': shape },
      selectedIds: ['note:aug-pto'],
    })?.id).toBe('note:aug-pto')
  })
})

describe('parseFontSize', () => {
  it('accepts 18, "18", and "18pt"', () => {
    expect(parseFontSize(18)).toBe(18)
    expect(parseFontSize('18')).toBe(18)
    expect(parseFontSize('18pt')).toBe(18)
  })
})
