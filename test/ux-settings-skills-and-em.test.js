// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@radix-ui/react-tooltip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsPage } from '../src/pages/SettingsPage.jsx'
import { SkillsSettings } from '../src/pages/SkillsSettings.jsx'
import { EmSettings } from '../src/pages/EmSettings.jsx'
import { SettingsModal } from '../src/components/SettingsModal.jsx'
import { Tooltip } from '../src/components/ui/Tooltip.jsx'

function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function setSelectValue(select, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
  setter.call(select, value)
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushPromises() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

function jsonResponse(body, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => structuredClone(body),
  })
}

function mount(node) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(node)
  })
  return {
    host,
    rerender: (next) => act(() => { root.render(next) }),
    unmount: () => {
      act(() => root.unmount())
      host.remove()
    },
  }
}

function skillsPayload(userSkills) {
  const invalid = userSkills.filter((skill) => skill.status === 'invalid').length
  const userEnabled = userSkills.filter((skill) => skill.status !== 'invalid' && skill.enabled).length
  return {
    skillsDir: '/tmp/vault/skills',
    userSkills: structuredClone(userSkills),
    builtinSkills: [],
    summary: {
      userTotal: userSkills.length,
      userEnabled,
      builtinTotal: 0,
      builtinEnabled: 0,
      invalid,
    },
  }
}

describe('Cluster 10-Settings regressions', () => {
  let savedReactActEnv
  let savedFetch
  let cleanup

  beforeEach(() => {
    savedReactActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    savedFetch = globalThis.fetch
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    cleanup = []
  })

  afterEach(() => {
    for (const fn of cleanup.reverse()) fn()
    cleanup = []
    globalThis.fetch = savedFetch
    globalThis.IS_REACT_ACT_ENVIRONMENT = savedReactActEnv
    vi.restoreAllMocks()
  })

  it.each([null, 'This vault is in Dropbox. Wait for sync to finish.'])(
    'shows a Cloud sync row in General only when health reports a warning (%s)', async (syncFolderWarning) => {
      globalThis.fetch = vi.fn((url) => jsonResponse(url === '/health' ? { version: '1.0', syncFolderWarning } : {}))
      const mounted = mount(createElement(SettingsPage, { target: 'general' }))
      cleanup.push(mounted.unmount)
      await flushPromises()
      expect(mounted.host.querySelector('[data-testid="settings-version"]').textContent).toContain('1.0')
      const row = mounted.host.querySelector('[data-testid="settings-sync-warning"]')
      if (syncFolderWarning) {
        expect(row.textContent).toContain('Cloud sync')
        expect(row.textContent).toContain(syncFolderWarning)
      } else {
        expect(row).toBeNull()
      }
    },
  )

  it('UX-61: sets aria-pressed and resets statusFilter when the last paused or invalid skill disappears', async () => {
    let skills = [
      { id: 'alpha', name: 'alpha', description: 'Enabled skill', status: 'ok', enabled: true, source: 'vault', relpath: 'skills/alpha.md' },
      { id: 'beta', name: 'beta', description: 'Paused skill', status: 'ok', enabled: false, source: 'vault', relpath: 'skills/beta.md' },
      { id: 'broken', name: 'broken', description: '', error: 'Missing body', status: 'invalid', enabled: false, source: 'vault', relpath: 'skills/broken.md' },
    ]
    globalThis.fetch = vi.fn((url, init = {}) => {
      const path = String(url)
      const method = (init.method || 'GET').toUpperCase()
      if (path === '/api/skills' && method === 'GET') return jsonResponse(skillsPayload(skills))
      if (path === '/api/skills/beta' && method === 'PATCH') {
        const body = JSON.parse(init.body)
        skills = skills.map((s) => (s.name === 'beta' ? { ...s, enabled: body.enabled } : s))
        return jsonResponse({ ok: true })
      }
      if (path === '/api/skills/broken' && method === 'DELETE') {
        skills = skills.filter((s) => s.name !== 'broken')
        return jsonResponse({ ok: true })
      }
      return jsonResponse({ error: `unexpected ${method} ${path}` }, 404)
    })

    const mounted = mount(createElement(SkillsSettings))
    cleanup.push(mounted.unmount)
    await flushPromises()

    const offPill = () => mounted.host.querySelector('[data-testid="skills-filter-off"]')
    const invalidPill = () => mounted.host.querySelector('[data-testid="skills-filter-invalid"]')

    expect(offPill().getAttribute('aria-pressed')).toBe('false')
    expect(invalidPill().getAttribute('aria-pressed')).toBe('false')

    // Filter to paused, then re-enable the last paused skill.
    act(() => offPill().click())
    expect(offPill().getAttribute('aria-pressed')).toBe('true')
    expect(mounted.host.querySelectorAll('[data-testid^="skill-row-"]')).toHaveLength(1)
    expect(mounted.host.querySelector('[data-testid="skill-row-beta"]')).not.toBeNull()

    act(() => mounted.host.querySelector('[data-testid="skill-toggle-beta"]').click())
    await flushPromises()

    expect(offPill()).toBeNull()
    expect(mounted.host.querySelector('[data-testid="skills-no-match"]')).toBeNull()
    expect(mounted.host.querySelector('[data-testid="skill-row-alpha"]')).not.toBeNull()
    expect(mounted.host.querySelector('[data-testid="skill-row-beta"]')).not.toBeNull()

    // Filter to invalid, then delete the last invalid skill.
    act(() => invalidPill().click())
    expect(invalidPill().getAttribute('aria-pressed')).toBe('true')
    expect(mounted.host.querySelectorAll('[data-testid^="skill-row-"]')).toHaveLength(1)
    expect(mounted.host.querySelector('[data-testid="skill-row-broken"]')).not.toBeNull()

    act(() => mounted.host.querySelector('[data-testid="skill-row-broken"] .skill-row__body').click())
    act(() => mounted.host.querySelector('[data-testid="skill-delete-broken"]').click())
    act(() => mounted.host.querySelector('[data-testid="skill-delete-confirm-broken"]').click())
    await flushPromises()

    expect(invalidPill()).toBeNull()
    expect(mounted.host.querySelector('[data-testid="skills-no-match"]')).toBeNull()
    expect(mounted.host.querySelector('[data-testid="skill-row-alpha"]')).not.toBeNull()
    expect(mounted.host.querySelector('[data-testid="skill-row-beta"]')).not.toBeNull()
  })

  it('UX-65: swallows Escape in filter and New skill form, and restores focus when clearing filter', async () => {
    const skills = [
      { id: 'alpha', name: 'alpha', description: 'First skill', status: 'ok', enabled: true, source: 'vault', relpath: 'skills/alpha.md' },
      { id: 'beta', name: 'beta', description: 'Second skill', status: 'ok', enabled: true, source: 'vault', relpath: 'skills/beta.md' },
    ]
    globalThis.fetch = vi.fn(() => jsonResponse(skillsPayload(skills)))

    const parentKeyDown = vi.fn()
    const mounted = mount(createElement('div', { onKeyDown: parentKeyDown }, createElement(SkillsSettings)))
    cleanup.push(mounted.unmount)
    await flushPromises()

    const filterInput = mounted.host.querySelector('[data-testid="skills-filter-input"]')
    act(() => { setInputValue(filterInput, 'alpha') })
    expect(filterInput.value).toBe('alpha')

    let escEvent
    act(() => {
      escEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      filterInput.dispatchEvent(escEvent)
    })
    expect(escEvent.defaultPrevented).toBe(true)
    expect(parentKeyDown).not.toHaveBeenCalled()
    expect(filterInput.value).toBe('')

    act(() => { setInputValue(filterInput, 'beta') })
    const clearBtn = mounted.host.querySelector('button[aria-label="Clear filter"]')
    expect(clearBtn).not.toBeNull()
    act(() => {
      clearBtn.focus()
      clearBtn.click()
    })
    expect(filterInput.value).toBe('')
    expect(document.activeElement).toBe(filterInput)

    const newBtn = mounted.host.querySelector('[data-testid="skills-new-btn"]')
    act(() => newBtn.click())
    const createName = mounted.host.querySelector('[data-testid="skills-create-name"]')
    expect(createName).not.toBeNull()

    let formEsc
    act(() => {
      formEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      createName.dispatchEvent(formEsc)
    })
    expect(formEsc.defaultPrevented).toBe(true)
    expect(parentKeyDown).not.toHaveBeenCalled()
    expect(mounted.host.querySelector('[data-testid="skills-create-form"]')).toBeNull()
  })

  it('UX-66: clears key error on edit and focuses Local model URL only when opened via Set up…', async () => {
    globalThis.fetch = vi.fn((url) => {
      if (String(url) === '/api/muse/status') {
        return jsonResponse({ muse: 'needs-key', baseUrl: '', hasOpenRouter: false, hasOpenAi: false })
      }
      return jsonResponse({ error: 'unexpected' }, 404)
    })

    const mounted = mount(createElement(EmSettings))
    cleanup.push(mounted.unmount)
    await flushPromises()

    const keyInput = mounted.host.querySelector('[data-testid="em-api-key"]')
    const keyForm = mounted.host.querySelector('[data-testid="em-api-key-form"]')
    act(() => { setInputValue(keyInput, 'invalid-key') })
    act(() => { keyForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    await flushPromises()

    expect(mounted.host.querySelector('[data-testid="settings-save-error"]')).not.toBeNull()

    act(() => { setInputValue(keyInput, 'sk-or-v1-') })
    expect(mounted.host.querySelector('[data-testid="settings-save-error"]')).toBeNull()

    act(() => { mounted.host.querySelector('[data-testid="em-local-setup"]').click() })
    const baseUrlInput = mounted.host.querySelector('[data-testid="em-base-url"]')
    expect(baseUrlInput).not.toBeNull()
    expect(document.activeElement).toBe(baseUrlInput)
  })

  it('UX-66: does not steal focus when Local model URL is already open on mount', async () => {
    globalThis.fetch = vi.fn((url) => {
      if (String(url) === '/api/muse/status') {
        return jsonResponse({ muse: 'needs-key', baseUrl: 'http://127.0.0.1:11434/v1', hasOpenRouter: false, hasOpenAi: false })
      }
      return jsonResponse({ error: 'unexpected' }, 404)
    })

    const outside = document.createElement('button')
    outside.textContent = 'Outside'
    document.body.appendChild(outside)
    cleanup.push(() => outside.remove())
    outside.focus()

    const mounted = mount(createElement(EmSettings))
    cleanup.push(mounted.unmount)
    await flushPromises()

    expect(mounted.host.querySelector('[data-testid="em-base-url"]')).not.toBeNull()
    expect(document.activeElement).toBe(outside)
  })

  it('UX-67: keeps open custom model field mounted across unrelated saves for OpenAI and OpenRouter', async () => {
    let state = {
      muse: 'ready',
      provider: 'openai',
      providerChoice: 'openai',
      providers: { openai: true, openrouter: true },
      hasOpenAi: true,
      hasOpenRouter: true,
      openAiModels: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol'],
      conversationModel: '',
      deepModel: '',
      visionModel: '',
      resolvedConversationModel: 'gpt-6.1-terra',
      resolvedDeepModel: 'gpt-6.2-sol',
      resolvedVisionModel: 'gpt-6-luna',
    }

    globalThis.fetch = vi.fn((url, init = {}) => {
      const path = String(url)
      if (path === '/api/muse/status') return jsonResponse(state)
      if (path === '/api/muse/keys') {
        const patch = JSON.parse(init.body)
        if (patch.preferredModel !== undefined) state = { ...state, conversationModel: patch.preferredModel }
        if (patch.deepModel !== undefined) state = { ...state, deepModel: patch.deepModel }
        if (patch.visionModel !== undefined) state = { ...state, visionModel: patch.visionModel }
        state = { ...state, openAiModels: [...state.openAiModels] }
        return jsonResponse(state)
      }
      if (path.startsWith('/api/memory')) return jsonResponse({ items: [] })
      if (path.startsWith('/api/board-ask')) return jsonResponse({ askPerBoard: {} })
      return jsonResponse({})
    })

    const openAiMount = mount(createElement(EmSettings))
    await flushPromises()

    act(() => { setSelectValue(openAiMount.host.querySelector('[data-testid="em-deep-model"]'), '__custom__') })
    expect(openAiMount.host.querySelector('[data-testid="em-deep-model-custom"]')).not.toBeNull()

    act(() => { setSelectValue(openAiMount.host.querySelector('[data-testid="em-preferred-model"]'), 'gpt-6.1-terra') })
    await flushPromises()

    expect(openAiMount.host.querySelector('[data-testid="em-deep-model-custom"]')).not.toBeNull()
    expect(openAiMount.host.querySelector('[data-testid="em-deep-model"]').value).toBe('__custom__')
    openAiMount.unmount()

    state = { ...state, provider: 'openrouter', providerChoice: 'openrouter', conversationModel: '', deepModel: '' }
    const openRouterMount = mount(createElement(EmSettings))
    cleanup.push(openRouterMount.unmount)
    await flushPromises()

    act(() => { setSelectValue(openRouterMount.host.querySelector('[data-testid="em-deep-model"]'), '__custom__') })
    expect(openRouterMount.host.querySelector('[data-testid="em-deep-model-custom"]')).not.toBeNull()

    act(() => { setSelectValue(openRouterMount.host.querySelector('[data-testid="em-preferred-model"]'), 'anthropic/claude-sonnet-5.5') })
    await flushPromises()

    expect(openRouterMount.host.querySelector('[data-testid="em-deep-model-custom"]')).not.toBeNull()
    expect(openRouterMount.host.querySelector('[data-testid="em-deep-model"]').value).toBe('__custom__')
  })

  it('UX-62: restores focus with preventScroll without opening Tooltip, while keeping focus-visible Tooltip working', async () => {
    const origShowModal = HTMLDialogElement.prototype.showModal
    const origClose = HTMLDialogElement.prototype.close
    const origFocus = HTMLButtonElement.prototype.focus
    const origResizeObserver = globalThis.ResizeObserver
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    // Match Chromium: autoFocus inside a closed <dialog> does not steal focus before showModal().
    HTMLButtonElement.prototype.focus = function focus(options) {
      const dialog = this.closest('dialog')
      if (dialog && !dialog.hasAttribute('open')) return undefined
      return origFocus.call(this, options)
    }
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute('open', '')
      this.querySelector('.settings-modal__close')?.focus()
    }
    HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute('open')
    }
    cleanup.push(() => {
      HTMLDialogElement.prototype.showModal = origShowModal
      HTMLDialogElement.prototype.close = origClose
      HTMLButtonElement.prototype.focus = origFocus
      globalThis.ResizeObserver = origResizeObserver
    })

    globalThis.fetch = vi.fn((url) => {
      if (String(url) === '/api/muse/status') return jsonResponse({ muse: 'needs-key', editions: false })
      if (String(url) === '/health') return jsonResponse({ version: '0.1.0' })
      return jsonResponse({})
    })

    function Harness({ open }) {
      return createElement(
        TooltipProvider,
        { delayDuration: 0 },
        createElement(
          Tooltip,
          { content: 'Settings', shortcut: '⌘,' },
          createElement('button', { type: 'button', 'data-testid': 'settings-toggle' }, 'Settings'),
        ),
        open ? createElement(SettingsModal, { onClose: () => {} }) : null,
      )
    }

    const mounted = mount(createElement(Harness, { open: false }))
    cleanup.push(mounted.unmount)
    const toggle = mounted.host.querySelector('[data-testid="settings-toggle"]')
    const origToggleMatches = toggle.matches.bind(toggle)
    // Mouse click on Settings button focuses without :focus-visible so no tooltip opens beforehand.
    toggle.matches = (selector) => (selector === ':focus-visible' ? false : origToggleMatches(selector))
    const focusSpy = vi.spyOn(toggle, 'focus')
    act(() => { toggle.focus() })
    focusSpy.mockClear()

    mounted.rerender(createElement(Harness, { open: true }))
    await flushPromises()

    // Even if :focus-visible is true when closing (e.g. Escape), restoreFocusWithoutTooltip suppresses Tooltip.
    toggle.matches = (selector) => (selector === ':focus-visible' ? true : origToggleMatches(selector))
    mounted.rerender(createElement(Harness, { open: false }))

    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true })
    expect(document.activeElement).toBe(toggle)
    expect(document.querySelector('[role="tooltip"], .hx-tooltip-content')).toBeNull()

    // Direct Tooltip check: focus without :focus-visible does not open; focus with :focus-visible does open.
    const tipHost = mount(createElement(
      TooltipProvider,
      { delayDuration: 0 },
      createElement(
        Tooltip,
        { content: 'Show Em', shortcut: '⌘/' },
        createElement('button', { type: 'button', 'data-testid': 'tip-trigger' }, 'Em'),
      ),
    ))
    cleanup.push(tipHost.unmount)
    const trigger = tipHost.host.querySelector('[data-testid="tip-trigger"]')
    const origMatches = trigger.matches.bind(trigger)

    trigger.matches = (selector) => (selector === ':focus-visible' ? false : origMatches(selector))
    act(() => { trigger.focus() })
    expect(document.querySelector('[role="tooltip"], .hx-tooltip-content')).toBeNull()

    act(() => { trigger.blur() })
    trigger.matches = (selector) => (selector === ':focus-visible' ? true : origMatches(selector))
    act(() => { trigger.focus() })
    expect(document.querySelector('.hx-tooltip-content')?.textContent).toContain('Show Em')
  })
})
