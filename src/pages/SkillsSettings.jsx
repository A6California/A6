import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, ExternalLink, FolderOpen, Plus, RefreshCw, Search } from 'lucide-react'
import { SettingsNote, SettingsPageHeader } from '../components/settings/SettingsRow.jsx'
import { ErrorLine, Switch } from '../components/settings/controls.jsx'
import {
  createVaultSkill,
  customizeBuiltinSkill,
  deleteCustomSkill,
  desktopSkillsBridge,
  fetchSkills,
  toggleSkillEnabled,
} from './skillsApi.js'

function humanSkillTitle(slug) {
  const words = String(slug || '').trim().split(/[-_]+/).filter(Boolean)
  if (!words.length) return String(slug || '')
  return words.map((word, index) => (index === 0 ? word[0].toUpperCase() + word.slice(1) : word)).join(' ')
}

function activeCountForTab(tab, summary) {
  if (tab === 'builtin') return summary?.builtinEnabled ?? 0
  if (tab === 'all') return (summary?.userEnabled ?? 0) + (summary?.builtinEnabled ?? 0)
  return summary?.userEnabled ?? 0
}

function totalCountForTab(tab, summary) {
  if (tab === 'yours') return summary?.userTotal ?? 0
  if (tab === 'builtin') return summary?.builtinTotal ?? 0
  return (summary?.userTotal ?? 0) + (summary?.builtinTotal ?? 0)
}

function pausedCountForTab(tab, summary) {
  const invalid = summary?.invalid || 0
  const userOff = Math.max(0, (summary?.userTotal || 0) - invalid - (summary?.userEnabled || 0))
  const builtinOff = (summary?.builtinTotal || 0) - (summary?.builtinEnabled || 0)
  if (tab === 'builtin') return builtinOff
  if (tab === 'yours') return userOff
  return userOff + builtinOff
}

function statusFilterEmpty(statusFilter, tab, data) {
  if (!data) return false
  if (statusFilter === 'invalid') return tab === 'builtin' || !(data.summary?.invalid > 0)
  if (statusFilter === 'off') return pausedCountForTab(tab, data.summary) === 0
  return false
}

function matchesQuery(skill, query) {
  if (!query) return true
  const haystack = [
    skill.name,
    humanSkillTitle(skill.name),
    skill.id,
    skill.description,
    skill.extends,
    ...(skill.triggers || []),
    ...(skill.extendedBy || []).map((e) => e.name),
  ].filter(Boolean).join(' ').toLowerCase()
  return query.split(/\s+/).every((word) => haystack.includes(word))
}

function filterItems(list, { query, statusFilter }) {
  const q = query.trim().toLowerCase()
  return list.filter((item) => {
    if (!matchesQuery(item, q)) return false
    if (statusFilter === 'invalid') return item.status === 'invalid'
    if (statusFilter === 'off') return item.status !== 'invalid' && !item.enabled
    if (statusFilter === 'on') return item.status !== 'invalid' && item.enabled
    return true
  })
}

function buildRows({ data, tab, query, statusFilter }) {
  const users = (data?.userSkills || []).map((skill) => ({ ...skill, kind: 'user', key: `user:${skill.id}` }))
  const builtins = (data?.builtinSkills || []).map((skill) => ({
    ...skill,
    kind: 'builtin',
    status: 'ok',
    key: `builtin:${skill.id}`,
  }))
  const source = tab === 'yours' ? users : tab === 'builtin' ? builtins : [...users, ...builtins]
  return filterItems(source, { query, statusFilter })
}

function resolveCopyTarget(data, relpath) {
  if (!relpath) return data?.skillsDir || 'skills/'
  const root = data?.skillsDir?.replace(/\/skills$/, '') || ''
  return `${root}/${relpath}`
}

function SkillTabs({ tab, onChange, summary }) {
  const yours = summary?.userTotal ?? 0
  const builtins = summary?.builtinTotal ?? 0
  const tabs = [
    { id: 'yours', label: 'Yours', count: yours },
    { id: 'builtin', label: 'Built-in', count: builtins },
    { id: 'all', label: 'All', count: yours + builtins },
  ]
  return (
    <div className="skills-tabs" role="tablist" aria-label="Skill groups">
      {tabs.map((item) => {
        const active = tab === item.id
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={`skills-tab${active ? ' skills-tab--active' : ''}`}
            data-testid={`skills-tab-${item.id}`}
            onClick={() => onChange(item.id)}
          >
            <span>{item.label}</span>
            <span className="skills-tab__count">{item.count}</span>
          </button>
        )
      })}
    </div>
  )
}

function SkillFilterPills({ tab, statusFilter, onStatusFilter, invalidCount, offCount, countText }) {
  const toggleStatus = (next) => onStatusFilter(statusFilter === next ? 'all' : next)
  return (
    <div className="skills-toolbar__meta">
      {invalidCount > 0 && tab !== 'builtin' && (
        <button
          type="button"
          className={`skills-pill skills-pill--warn${statusFilter === 'invalid' ? ' skills-pill--selected' : ''}`}
          aria-pressed={statusFilter === 'invalid'}
          data-testid="skills-filter-invalid"
          onClick={() => toggleStatus('invalid')}
        >
          <span className="settings-dot settings-dot--warn" />
          {invalidCount} needs fix
        </button>
      )}
      {offCount > 0 && (
        <button
          type="button"
          className={`skills-pill${statusFilter === 'off' ? ' skills-pill--selected' : ''}`}
          aria-pressed={statusFilter === 'off'}
          data-testid="skills-filter-off"
          onClick={() => toggleStatus('off')}
        >
          {offCount} paused
        </button>
      )}
      <span className="skills-count-label" data-testid="skills-count-label">{countText}</span>
    </div>
  )
}

function SkillFilterBar({ tab, query, onQuery, statusFilter, onStatusFilter, summary, showingCount, totalInTab }) {
  const inputRef = useRef(null)
  const countText = query || statusFilter !== 'all'
    ? `${showingCount} of ${totalInTab}`
    : `${activeCountForTab(tab, summary)} active`
  const handleKeyDown = (event) => {
    if (event.key !== 'Escape' || !query) return
    event.preventDefault()
    event.stopPropagation()
    onQuery('')
  }
  const handleClear = () => {
    onQuery('')
    inputRef.current?.focus({ preventScroll: true })
  }
  return (
    <div className="skills-toolbar__filter">
      <label className="skills-search">
        <Search size={14} strokeWidth={1.6} aria-hidden />
        <input
          ref={inputRef}
          type="search"
          className="skills-search__input"
          placeholder="Filter skills by name, trigger, or description…"
          aria-label="Filter skills"
          data-testid="skills-filter-input"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        {query && (
          <button type="button" className="skills-search__clear" aria-label="Clear filter" onClick={handleClear}>
            ×
          </button>
        )}
      </label>
      <SkillFilterPills
        tab={tab}
        statusFilter={statusFilter}
        onStatusFilter={onStatusFilter}
        invalidCount={summary?.invalid || 0}
        offCount={pausedCountForTab(tab, summary)}
        countText={countText}
      />
    </div>
  )
}

function SkillToolbarActions({ hasDesktop, copiedPath, refreshing, newBtnRef, onNew, onOpenFolder, onRefresh }) {
  const folderLabel = hasDesktop ? 'Open folder' : (copiedPath ? 'Path copied' : 'Copy path')
  return (
    <div className="skills-toolbar__actions">
      <button ref={newBtnRef} type="button" className="settings-btn" data-testid="skills-new-btn" onClick={onNew}>
        <Plus size={14} strokeWidth={1.75} aria-hidden />
        <span>New skill</span>
      </button>
      <button type="button" className="settings-btn" data-testid="skills-open-folder" onClick={onOpenFolder}>
        <FolderOpen size={14} strokeWidth={1.65} aria-hidden />
        <span>{folderLabel}</span>
      </button>
      <button
        type="button"
        className="settings-btn skills-icon-btn"
        aria-label="Reload skills from folder"
        title="Reload skills from folder"
        data-testid="skills-refresh"
        disabled={refreshing}
        onClick={onRefresh}
      >
        <RefreshCw size={14} strokeWidth={1.65} aria-hidden />
      </button>
    </div>
  )
}

function SkillToolbar(props) {
  const showFilterBar = props.totalInTab > 0 || Boolean(props.query) || props.statusFilter !== 'all'
  return (
    <div className="skills-toolbar" data-testid="skills-toolbar">
      <div className="skills-toolbar__top">
        <SkillTabs tab={props.tab} onChange={props.onTab} summary={props.summary} />
        <SkillToolbarActions
          hasDesktop={props.hasDesktop}
          copiedPath={props.copiedPath}
          refreshing={props.refreshing}
          newBtnRef={props.newBtnRef}
          onNew={props.onNew}
          onOpenFolder={props.onOpenFolder}
          onRefresh={props.onRefresh}
        />
      </div>
      {showFilterBar && <SkillFilterBar {...props} />}
    </div>
  )
}

function NewSkillForm({ builtins, onCreated, onCancel }) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [extendsId, setExtendsId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    if (!name.trim()) {
      setError('Give the skill a short name (for example, standup-notes).')
      return
    }
    setBusy(true)
    setError('')
    try {
      await onCreated(await createVaultSkill({ name, description, extendsId }))
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  function handleKeyDown(event) {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    if (!busy) onCancel()
  }

  return (
    <form className="skills-create" data-testid="skills-create-form" onSubmit={submit} onKeyDown={handleKeyDown}>
      <div className="skills-create__grid">
        <label className="skills-create__field">
          <span className="skills-create__label">Name</span>
          <input
            className="settings-control skills-create__input"
            placeholder="standup-notes"
            value={name}
            autoFocus
            spellCheck={false}
            data-testid="skills-create-name"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="skills-create__field">
          <span className="skills-create__label">Extends built-in (optional)</span>
          <select
            className="settings-control settings-control--select skills-create__input"
            value={extendsId}
            data-testid="skills-create-extends"
            onChange={(event) => setExtendsId(event.target.value)}
          >
            <option value="">Standalone skill</option>
            {builtins.map((item) => (
              <option key={item.id} value={item.id}>{item.name}</option>
            ))}
          </select>
        </label>
      </div>
      <label className="skills-create__field">
        <span className="skills-create__label">When Em should load it</span>
        <input
          className="settings-control skills-create__input"
          placeholder='Turn raw notes into Yesterday / Today / Blockers. Triggers: "standup"'
          value={description}
          data-testid="skills-create-desc"
          onChange={(event) => setDescription(event.target.value)}
        />
      </label>
      {error && <ErrorLine testId="skills-create-error">{error}</ErrorLine>}
      <div className="skills-create__actions">
        <button type="button" className="settings-btn settings-btn--quiet" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="settings-btn settings-btn--primary" disabled={busy} data-testid="skills-create-submit">
          {busy ? 'Creating…' : 'Create skill'}
        </button>
      </div>
    </form>
  )
}

function SkillDeleteControl({ name, deleting, onDelete }) {
  const [confirming, setConfirming] = useState(false)
  if (!confirming) {
    return (
      <button
        type="button"
        className="settings-btn settings-btn--quiet"
        data-testid={`skill-delete-${name}`}
        onClick={() => setConfirming(true)}
      >
        Delete
      </button>
    )
  }
  return (
    <>
      <button type="button" className="settings-btn settings-btn--quiet" disabled={deleting} onClick={() => setConfirming(false)}>
        Cancel
      </button>
      <button
        type="button"
        className="settings-btn skill-btn--danger"
        disabled={deleting}
        data-testid={`skill-delete-confirm-${name}`}
        onClick={() => onDelete(name)}
      >
        {deleting ? 'Deleting…' : 'Delete file'}
      </button>
    </>
  )
}

function SkillDetail({ item, hasDesktop, onOpen, onDelete, onCopyPath, deleting }) {
  return (
    <div className="skill-row__detail" data-testid={`skill-detail-${item.name}`}>
      {item.error && (
        <p className="skill-row__error" role="alert">
          <span className="settings-dot settings-dot--warn" />
          {item.error}
        </p>
      )}
      {item.description && <p className="skill-row__full-desc">{item.description}</p>}
      <div className="skill-row__meta-grid">
        <div>
          <span className="skill-row__meta-label">Invoke in Em</span>
          <code className="skill-row__code">/{item.extends || item.name}</code>
        </div>
        {item.relpath && (
          <div>
            <span className="skill-row__meta-label">File</span>
            <code className="skill-row__code">{item.relpath}</code>
          </div>
        )}
        {item.triggers?.length > 0 && (
          <div>
            <span className="skill-row__meta-label">Triggers</span>
            <span className="skill-row__meta-value">{item.triggers.map((t) => `“${t}”`).join(', ')}</span>
          </div>
        )}
      </div>
      {item.kind === 'user' && (
        <div className="skill-row__detail-actions">
          {item.source === 'vault' && (
            <button type="button" className="settings-btn" onClick={() => (hasDesktop ? onOpen(item.name) : onCopyPath(item.relpath))}>
              <ExternalLink size={13} strokeWidth={1.65} aria-hidden />
              <span>{hasDesktop ? 'Open in editor' : 'Copy path'}</span>
            </button>
          )}
          <div className="skill-row__delete-group">
            <SkillDeleteControl name={item.name} deleting={deleting} onDelete={onDelete} />
          </div>
        </div>
      )}
    </div>
  )
}

function SkillRowTags({ item, isInvalid, hasExtensions }) {
  return (
    <>
      {!isInvalid && <span className="skill-row__slash">/{item.extends || item.name}</span>}
      {item.extends && <span className="skill-tag">extends {item.extends}</span>}
      {hasExtensions && <span className="skill-tag">customized</span>}
      {item.source === 'legacy' && <span className="skill-tag">legacy</span>}
      {isInvalid && (
        <span className="skill-tag skill-tag--warn">
          <span className="settings-dot settings-dot--warn" />
          Needs fix
        </span>
      )}
    </>
  )
}

function SkillRowControls({ item, isInvalid, hasExtensions, hasDesktop, busy, onOpen, onToggleExpand, onCustomize, onToggleEnabled }) {
  const isUser = item.kind === 'user'
  return (
    <div className="skill-row__controls">
      {isUser && item.source === 'vault' && (
        <button
          type="button"
          className="settings-btn settings-btn--quiet skill-row__action"
          data-testid={`skill-open-${item.name}`}
          onClick={() => (hasDesktop ? onOpen(item.name) : onToggleExpand())}
        >
          {hasDesktop ? 'Open' : 'Details'}
        </button>
      )}
      {!isUser && (
        <button
          type="button"
          className="settings-btn settings-btn--quiet skill-row__action"
          disabled={busy}
          data-testid={`skill-customize-${item.id}`}
          onClick={() => onCustomize(item)}
        >
          {hasExtensions ? 'Open custom' : 'Customize'}
        </button>
      )}
      <Switch
        label={`${item.enabled ? 'Disable' : 'Enable'} ${item.name}`}
        checked={Boolean(item.enabled) && !isInvalid}
        disabled={busy || isInvalid}
        testId={`skill-toggle-${item.name}`}
        onChange={(next) => onToggleEnabled(item, next)}
      />
    </div>
  )
}

function SkillRow({
  item,
  expanded,
  onToggleExpand,
  onToggleEnabled,
  onOpen,
  onCustomize,
  onDelete,
  onCopyPath,
  hasDesktop,
  busy,
}) {
  const isInvalid = item.status === 'invalid'
  const hasExtensions = item.kind !== 'user' && Array.isArray(item.extendedBy) && item.extendedBy.length > 0
  const muted = !isInvalid && !item.enabled
  const subtitle = isInvalid ? item.error : (item.description || 'No description')

  return (
    <div
      className={`skill-row${muted ? ' skill-row--muted' : ''}${expanded ? ' skill-row--expanded' : ''}`}
      data-testid={`skill-row-${item.name}`}
      data-skill-kind={item.kind}
      data-skill-status={item.status}
    >
      <div className="skill-row__main">
        <button type="button" className="skill-row__body" aria-expanded={expanded} onClick={onToggleExpand}>
          <span className="skill-row__chevron" aria-hidden>
            {expanded ? <ChevronDown size={14} strokeWidth={1.65} /> : <ChevronRight size={14} strokeWidth={1.65} />}
          </span>
          <span className="skill-row__text">
            <span className="skill-row__title-line">
              <span className="skill-row__name">{humanSkillTitle(item.name)}</span>
              <SkillRowTags item={item} isInvalid={isInvalid} hasExtensions={hasExtensions} />
            </span>
            <span className={`skill-row__desc${isInvalid ? ' skill-row__desc--warn' : ''}`}>{subtitle}</span>
          </span>
        </button>
        <SkillRowControls
          item={item}
          isInvalid={isInvalid}
          hasExtensions={hasExtensions}
          hasDesktop={hasDesktop}
          busy={busy}
          onOpen={onOpen}
          onToggleExpand={onToggleExpand}
          onCustomize={onCustomize}
          onToggleEnabled={onToggleEnabled}
        />
      </div>
      {expanded && (
        <SkillDetail
          item={item}
          hasDesktop={hasDesktop}
          onOpen={onOpen}
          onDelete={onDelete}
          onCopyPath={onCopyPath}
          deleting={busy}
        />
      )}
    </div>
  )
}

function EmptyUserSkills({ onNew, onOpenFolder, hasDesktop }) {
  return (
    <div className="skills-empty" data-testid="skills-empty">
      <div className="skills-empty__title">No custom skills yet</div>
      <p className="skills-empty__desc">
        Put Markdown files in your vault’s <code>skills/</code> folder, create one here, or ask Em to save a playbook for you.
      </p>
      <div className="skills-empty__actions">
        <button type="button" className="settings-btn" onClick={onNew}>New skill</button>
        {hasDesktop && (
          <button type="button" className="settings-btn settings-btn--quiet" onClick={onOpenFolder}>
            Open skills folder
          </button>
        )}
      </div>
    </div>
  )
}

function SkillListCard({
  data,
  tab,
  query,
  statusFilter,
  rows,
  expandedKey,
  busyKey,
  hasDesktop,
  onNew,
  onOpenFolder,
  onToggleExpand,
  onToggleEnabled,
  onOpen,
  onCustomize,
  onDelete,
  onCopyPath,
}) {
  const showEmptyUsers = data && tab === 'yours' && !query && statusFilter === 'all' && rows.length === 0
  return (
    <div
      className="settings-section__rows skills-card"
      data-setting-id={tab === 'builtin' ? 'skills.builtin' : 'skills.custom'}
      data-testid="skills-list"
    >
      {showEmptyUsers && <EmptyUserSkills onNew={onNew} onOpenFolder={onOpenFolder} hasDesktop={hasDesktop} />}
      {!showEmptyUsers && data && rows.length === 0 && (
        <div className="skills-no-match" data-testid="skills-no-match">No skills match this filter.</div>
      )}
      {rows.map((item) => (
        <SkillRow
          key={item.key}
          item={item}
          expanded={expandedKey === item.key}
          onToggleExpand={() => onToggleExpand(item.key)}
          onToggleEnabled={onToggleEnabled}
          onOpen={onOpen}
          onCustomize={onCustomize}
          onDelete={onDelete}
          onCopyPath={onCopyPath}
          hasDesktop={hasDesktop}
          busy={busyKey === item.key}
        />
      ))}
    </div>
  )
}

function useSkillsData() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setRefreshing(true)
    try {
      setData(await fetchSkills())
      setError('')
    } catch (err) {
      setError(err.message)
    } finally {
      setRefreshing(false)
    }
  }, [])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    const onFocus = () => { load({ quiet: true }) }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [load])

  return { data, error, setError, refreshing, load }
}

export function SkillsSettings() {
  const desktop = useMemo(() => desktopSkillsBridge(), [])
  const { data, error, setError, refreshing, load } = useSkillsData()
  const [tab, setTab] = useState('yours')
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [expandedKey, setExpandedKey] = useState(null)
  const [creating, setCreating] = useState(false)
  const [busyKey, setBusyKey] = useState('')
  const [copiedPath, setCopiedPath] = useState(false)
  const newBtnRef = useRef(null)

  const activeStatusFilter = statusFilterEmpty(statusFilter, tab, data) ? 'all' : statusFilter
  useEffect(() => {
    if (statusFilter !== activeStatusFilter) setStatusFilter(activeStatusFilter)
  }, [statusFilter, activeStatusFilter])

  const rows = useMemo(() => buildRows({ data, tab, query, statusFilter: activeStatusFilter }), [data, tab, query, activeStatusFilter])
  const totalInTab = totalCountForTab(tab, data?.summary)

  const handleCancelCreate = () => {
    setCreating(false)
    newBtnRef.current?.focus({ preventScroll: true })
  }

  const runAction = async (key, work) => {
    setBusyKey(key)
    try { await work() } catch (err) { setError(err.message) } finally { setBusyKey('') }
  }

  const revealSkill = async (slug) => {
    if (!slug) return
    if (desktop) return desktop.openFile(slug).catch(() => {})
    setTab('yours')
    setExpandedKey(`user:${slug}`)
  }

  async function handleCopyPath(relpath) {
    const target = resolveCopyTarget(data, relpath)
    try {
      await navigator.clipboard?.writeText(target)
      setCopiedPath(true)
      setTimeout(() => setCopiedPath(false), 1800)
    } catch { setError(`Skills folder: ${target}`) }
  }

  const handleOpenFolder = () => (desktop ? desktop.openFolder().catch((e) => setError(e.message)) : handleCopyPath(''))
  const handleOpenFile = (slug) => desktop?.openFile(slug).catch((e) => setError(e.message))
  const handleToggle = (item, enabled) => runAction(item.key, async () => {
    await toggleSkillEnabled(item.name, enabled, item.kind)
    await load({ quiet: true })
  })
  const handleDelete = (slug) => runAction(`user:${slug}`, async () => {
    await deleteCustomSkill(slug)
    setExpandedKey(null)
    await load({ quiet: true })
  })
  const handleCustomize = (builtin) => runAction(`builtin:${builtin.id}`, async () => {
    const result = await customizeBuiltinSkill(builtin.id)
    await load({ quiet: true })
    await revealSkill(result.skill?.name)
  })
  const handleCreated = async (result) => {
    setCreating(false)
    setTab('yours')
    setStatusFilter('all')
    setQuery('')
    await load({ quiet: true })
    await revealSkill(result.skill?.name)
  }

  return (
    <div data-testid="settings-skills-page">
      <SettingsPageHeader title="Skills">
        Markdown playbooks in your vault that Em loads when they fit. Edit in any external editor.
      </SettingsPageHeader>
      {error && <div className="skills-banner-wrap"><ErrorLine testId="skills-error">{error}</ErrorLine></div>}
      {data?.configError && (
        <div className="skills-config-warn" role="alert" data-testid="skills-config-error">
          <span className="settings-dot settings-dot--warn" />
          <span>{data.configError}</span>
        </div>
      )}
      <SkillToolbar
        tab={tab}
        onTab={(next) => { setTab(next); setStatusFilter('all') }}
        query={query}
        onQuery={setQuery}
        statusFilter={activeStatusFilter}
        onStatusFilter={setStatusFilter}
        summary={data?.summary}
        showingCount={rows.length}
        totalInTab={totalInTab}
        newBtnRef={newBtnRef}
        onNew={() => setCreating((v) => !v)}
        onOpenFolder={handleOpenFolder}
        onRefresh={() => load()}
        copiedPath={copiedPath}
        hasDesktop={Boolean(desktop)}
        refreshing={refreshing}
      />
      {creating && (
        <NewSkillForm builtins={data?.builtinSkills || []} onCreated={handleCreated} onCancel={handleCancelCreate} />
      )}
      <SkillListCard
        data={data}
        tab={tab}
        query={query}
        statusFilter={activeStatusFilter}
        rows={rows}
        expandedKey={expandedKey}
        busyKey={busyKey}
        hasDesktop={Boolean(desktop)}
        onNew={() => setCreating(true)}
        onOpenFolder={handleOpenFolder}
        onToggleExpand={(key) => setExpandedKey((current) => (current === key ? null : key))}
        onToggleEnabled={handleToggle}
        onOpen={handleOpenFile}
        onCustomize={handleCustomize}
        onDelete={handleDelete}
        onCopyPath={handleCopyPath}
      />
      <SettingsNote>
        Files live in <code>skills/</code> · switches save to <code>.a6/skills.json</code> without editing your Markdown · type <code>/name</code> in Em to load a skill directly.
      </SettingsNote>
    </div>
  )
}
