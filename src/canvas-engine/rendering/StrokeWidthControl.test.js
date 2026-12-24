// @vitest-environment jsdom
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditableNumber, parseEditableDraft } from './StrokeWidthControl.jsx'

function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function mountControlled(initial, props = {}) {
  const onChangeSpy = vi.fn()
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  function Harness() {
    const [val, setVal] = useState(initial)
    return createElement(EditableNumber, {
      value: val,
      min: 0,
      max: 100,
      step: 1,
      label: 'Test number',
      ...props,
      onChange: (next) => {
        onChangeSpy(next)
        setVal(next)
      },
    })
  }
  act(() => {
    root.render(createElement(Harness))
  })
  return {
    host,
    onChangeSpy,
    unmount: () => act(() => root.unmount()),
  }
}

describe('parseEditableDraft', () => {
  it('returns null for empty/invalid drafts, preserves decimals, and clamps bounds', () => {
    expect(parseEditableDraft('', { min: 1, max: 100 })).toBeNull()
    expect(parseEditableDraft('   ', { min: 1, max: 100 })).toBeNull()
    expect(parseEditableDraft('abc', { min: 1, max: 100 })).toBeNull()
    expect(parseEditableDraft('1.5', { min: 0, max: 100 })).toBe(1.5)
    expect(parseEditableDraft('2.5', { min: 0, max: 100 })).toBe(2.5)
    expect(parseEditableDraft('-5', { min: 1, max: 100 })).toBe(1)
    expect(parseEditableDraft('150', { min: 1, max: 100 })).toBe(100)
  })
})

describe('EditableNumber', () => {
  let prevAct

  beforeEach(() => {
    prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    document.body.innerHTML = ''
  })

  afterEach(() => {
    document.body.innerHTML = ''
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct
    vi.restoreAllMocks()
  })

  it('preserves ArrowUp nudges when Enter is pressed', () => {
    const view = mountControlled(27, { min: 8, max: 200 })
    act(() => view.host.querySelector('button').click())
    const input = view.host.querySelector('input')
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    })
    expect(input.value).toBe('28')
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(view.host.querySelector('button').textContent).toBe('28')
    expect(view.onChangeSpy).toHaveBeenLastCalledWith(28)
    view.unmount()
  })

  it('keeps current value when cleared to empty string and blurred', () => {
    const view = mountControlled(16, { min: 1, max: 100 })
    act(() => view.host.querySelector('button').click())
    const input = view.host.querySelector('input')
    act(() => {
      setInputValue(input, '')
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    expect(view.onChangeSpy).not.toHaveBeenCalled()
    expect(view.host.querySelector('button').textContent).toBe('16')
    view.unmount()
  })

  it('preserves fractional values such as 1.5 and 2.5', () => {
    const view = mountControlled(1.5, { min: 0, max: 100, step: 0.5 })
    act(() => view.host.querySelector('button').click())
    let input = view.host.querySelector('input')
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(view.onChangeSpy).toHaveBeenLastCalledWith(1.5)

    act(() => view.host.querySelector('button').click())
    input = view.host.querySelector('input')
    act(() => {
      setInputValue(input, '2.5')
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(view.onChangeSpy).toHaveBeenLastCalledWith(2.5)
    expect(view.host.querySelector('button').textContent).toBe('2.5')
    view.unmount()
  })

  it('cancels typed edits on Escape without letting blur commit them', () => {
    const view = mountControlled(28, { min: 8, max: 200 })
    act(() => view.host.querySelector('button').click())
    const input = view.host.querySelector('input')
    act(() => {
      setInputValue(input, '99')
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    expect(view.onChangeSpy).not.toHaveBeenCalled()
    expect(view.host.querySelector('button').textContent).toBe('28')
    view.unmount()
  })

  it('reverts live ArrowUp nudges when cancelled with Escape', () => {
    const view = mountControlled(20, { min: 8, max: 200 })
    act(() => view.host.querySelector('button').click())
    const input = view.host.querySelector('input')
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(view.onChangeSpy).toHaveBeenLastCalledWith(20)
    expect(view.host.querySelector('button').textContent).toBe('20')
    view.unmount()
  })
})
