import { useEffect, useMemo, useRef, useState } from 'react'
import { CircleUserRound, FlaskConical, Keyboard, Layers, Mic, Newspaper, Search, Shapes, Terminal } from 'lucide-react'
import { EmMark } from '../icons/EmMark.jsx'
import { resolveSettingsTarget, searchSettings, visiblePages } from '../../settings/registry.js'
import { SettingsTargetContext } from './SettingsRow.jsx'
import './settings.css'

const ICONS = {
  general: (props) => <CircleUserRound {...props} />,
  canvas: (props) => <Shapes {...props} />,
  em: ({ size }) => <EmMark size={size} />,
  skills: (props) => <Layers {...props} />,
  shortcuts: (props) => <Keyboard {...props} />,
  editions: (props) => <Newspaper {...props} />,
  dictation: (props) => <Mic {...props} />,
  experimental: (props) => <FlaskConical {...props} />,
  adminDev: (props) => <Terminal {...props} />,
}

const FOCUSABLE_CONTROL = 'input:not([disabled]), select:not([disabled]), button:not([disabled]), textarea:not([disabled]), a[href]'

function findSettingRow(pane, settingId) {
  if (!pane || !settingId) return null
  return [...pane.querySelectorAll('[data-setting-id]')].find((el) => el.dataset.settingId === settingId) || null
}

export function focusSettingsPane(pane, settingId = null) {
  if (!pane) return null
  const row = findSettingRow(pane, settingId)
  const target = row?.querySelector(FOCUSABLE_CONTROL) || pane
  target.focus?.({ preventScroll: true })
  return target
}

let lastPage = 'general'

/** Apply deep-link target once async ctx flags (such as editionsEnabled) hydrate. */
function useAsyncSettingsTarget({ target, initialPage, ctx, setPageId, setFocusTarget }) {
  const applied = useRef(initialPage ? target : null)
  useEffect(() => {
    if (!target || applied.current === target) return
    const resolved = resolveSettingsTarget(target, ctx)
    if (!resolved.page) return
    applied.current = target
    setPageId(resolved.page)
    setFocusTarget(resolved.setting ? { id: resolved.setting, focus: true } : null)
  }, [target, ctx, setPageId, setFocusTarget])
}

/**
 * Settings: nav with search on the left, one page on the right.
 * `pages` maps page id → component. `ctx` decides which pages show
 * (see pageVisibility in the registry). `target` is a page or setting id.
 */
export function SettingsShell({ pages, ctx, target, footer, labels = {} }) {
  const initial = resolveSettingsTarget(target, ctx)
  const [pageId, setPageId] = useState(initial.page || lastPage)
  const [focusTarget, setFocusTarget] = useState(initial.setting ? { id: initial.setting, focus: true } : null)
  const [query, setQuery] = useState('')
  const searchRef = useRef(null)
  const paneRef = useRef(null)
  const pendingFocusRef = useRef(null)

  useAsyncSettingsTarget({ target, initialPage: initial.page, ctx, setPageId, setFocusTarget })

  const navPages = visiblePages(ctx)
  const current = navPages.some((page) => page.id === pageId) ? pageId : navPages[0]?.id
  const results = useMemo(() => searchSettings(query, ctx), [query, ctx])
  const Page = pages[current]

  useEffect(() => { lastPage = current }, [current])

  useEffect(() => {
    if (query || !pendingFocusRef.current) return
    const { settingId } = pendingFocusRef.current
    pendingFocusRef.current = null
    focusSettingsPane(paneRef.current, settingId)
  }, [query, current, focusTarget])

  // ⌘F searches settings while they are open, wherever focus is in the modal.
  useEffect(() => {
    const onKey = (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'f') return
      event.preventDefault()
      searchRef.current?.focus()
      searchRef.current?.select()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [])

  function open(nextPage, settingId = null, { moveFocus = false } = {}) {
    if (moveFocus) {
      pendingFocusRef.current = { settingId }
      paneRef.current?.focus?.({ preventScroll: true })
    }
    setPageId(nextPage)
    setQuery('')
    setFocusTarget(settingId ? { id: settingId, focus: false } : null)
    paneRef.current?.scrollTo?.({ top: 0 })
  }

  const groups = []
  for (const page of navPages) {
    const group = page.group || ''
    if (!groups.length || groups[groups.length - 1].group !== group) groups.push({ group, pages: [] })
    groups[groups.length - 1].pages.push(page)
  }

  return (
    <div className="settings-shell" data-testid="settings-page">
      <nav className="settings-nav" aria-label="Settings sections">
        <h1 id="settings-title" className="settings-nav__heading">Settings</h1>
        <label className="settings-search">
          <Search size={14} strokeWidth={1.6} aria-hidden />
          <input
            ref={searchRef}
            type="search"
            className="settings-search__input"
            placeholder="Search settings"
            aria-label="Search settings"
            data-testid="settings-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.preventDefault()
                event.stopPropagation()
                setQuery('')
              } else if (event.key === 'Enter' && results[0]) {
                event.preventDefault()
                open(results[0].page, results[0].id, { moveFocus: true })
              } else if (event.key === 'ArrowDown' && results.length) {
                event.preventDefault()
                paneRef.current?.querySelector('.settings-result')?.focus()
              }
            }}
          />
          {!query && <kbd className="settings-search__kbd">⌘F</kbd>}
        </label>
        <div
          className="settings-nav__list"
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            const items = [...event.currentTarget.querySelectorAll('.settings-nav__item')]
            const at = items.indexOf(document.activeElement)
            if (at < 0) return
            event.preventDefault()
            const next = items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]
            next.focus()
            next.click()
          }}
        >
          {groups.map(({ group, pages: groupPages }) => (
            <div key={group || 'top'} className="settings-nav__group">
              {group && <div className="settings-nav__title">{group}</div>}
              {groupPages.map((page) => {
                const Icon = ICONS[page.icon]
                const active = !query && page.id === current
                return (
                  <button
                    key={page.id}
                    type="button"
                    className={`settings-nav__item${active ? ' settings-nav__item--active' : ''}`}
                    aria-current={active ? 'page' : undefined}
                    data-testid={`settings-nav-${page.id}`}
                    onClick={() => open(page.id)}
                  >
                    {Icon && <Icon size={16} strokeWidth={1.6} />}
                    <span>{labels[page.id] || page.label}</span>
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        {footer && <div className="settings-nav__foot">{footer}</div>}
      </nav>
      <div ref={paneRef} tabIndex={-1} className="settings-pane" data-testid="settings-pane">
        <div className="settings-pane__inner">
          {query ? (
            <SearchResults
              query={query}
              results={results}
              labels={labels}
              onOpen={(result) => open(result.page, result.id, { moveFocus: true })}
              onBack={() => searchRef.current?.focus()}
            />
          ) : (
            <SettingsTargetContext.Provider value={focusTarget}>
              {Page && <Page key={current} ctx={ctx} />}
            </SettingsTargetContext.Provider>
          )}
        </div>
      </div>
    </div>
  )
}

function SearchResults({ query, results, labels, onOpen, onBack }) {
  if (!results.length) {
    return <p className="settings-results__empty" data-testid="settings-search-empty">No settings match “{query}”.</p>
  }
  return (
    <div className="settings-results" data-testid="settings-search-results"
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        const items = [...event.currentTarget.querySelectorAll('.settings-result')]
        const at = items.indexOf(document.activeElement)
        event.preventDefault()
        if (event.key === 'ArrowUp' && at <= 0) return onBack()
        items[Math.min(items.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1))]?.focus()
      }}>
      {results.map((result) => (
        <button key={result.id} type="button" className="settings-result"
          data-testid={`settings-result-${result.id}`} onClick={() => onOpen(result)}>
          <span className="settings-result__label">{result.label}</span>
          <span className="settings-result__crumb">{labels[result.page] || result.pageLabel} · {result.section}</span>
        </button>
      ))}
    </div>
  )
}
