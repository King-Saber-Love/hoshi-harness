/** Hoshi experts and skills UI: one sidebar catalog with native segmented tabs. */
window.__ModuleLoader__.load({
  id: '@deepseek-ai/hoshi-experts-client',
  factory(require) {
    const { createElement, useCallback, useEffect, useState } = require('react')
    const {
      Button, Input, Menu, Modal, Tag,
      SegmentedTabs,
      IconPlusOutlineRegular, IconChevronDownOutlineRegular,
      IconEditOutlineRegular, IconTrashOutlineRegular,
      IconUsersOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives/client')
    const LOCALE = 'hoshiExperts'
    const PANEL_ID = 'hoshi-experts'
    const EXPERT_PATH = '/api/hoshi-experts'
    const SKILL_PATH = '/api/hoshi-skills'
    const CONNECTOR_PATH = '/api/hoshi-connectors'
    const PLUGIN_PATH = '/api/hoshi-plugins'
    const CLEAR_EXPERT_ID = 'hoshi-clear-expert'

    /** Call the Host-owned expert proxy; the renderer never sees the gateway token. */
    async function expertApi(action, extra = {}) {
      const response = await fetch(EXPERT_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      })
      if (response.status === 204) return undefined
      const body = await response.json().catch(() => undefined)
      if (!response.ok) throw new Error(body?.message || `Expert request failed (${response.status})`)
      return body
    }

    /** Call the Host-owned market skill proxy; the renderer never sees the Gateway token. */
    async function skillApi(action, extra = {}) {
      const response = await fetch(SKILL_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      })
      if (response.status === 204) return undefined
      const body = await response.json().catch(() => undefined)
      if (!response.ok) throw new Error(body?.message || `Skill request failed (${response.status})`)
      return body
    }

    /** Call the Host-owned connector proxy; the renderer never sees the Gateway token. */
    async function connectorApi(action, extra = {}) {
      const response = await fetch(CONNECTOR_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      })
      if (response.status === 204) return undefined
      const body = await response.json().catch(() => undefined)
      if (!response.ok) throw new Error(body?.message || `Connector request failed (${response.status})`)
      return body
    }

    /** Call the Host-owned enterprise plugin market proxy. */
    async function pluginApi(action, extra = {}) {
      const response = await fetch(PLUGIN_PATH, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      })
      const body = await response.json().catch(() => undefined)
      if (!response.ok) throw new Error(body?.message || `Plugin request failed (${response.status})`)
      return body
    }

    const CATEGORIES = ['研发', '产品', '设计', '数据分析', '办公文档', '市场运营', '财务法务']
    const AVATAR_COLORS = [
      '#e5484d', '#f5a623', '#30a46c', '#0091ff', '#8e4ec6', '#12a594', '#e54666',
    ]
    const colorFor = (category) => AVATAR_COLORS[Math.max(0, CATEGORIES.indexOf(category)) % AVATAR_COLORS.length]

    // Style follows the official settings card grammar (AgentPresetSection.module.css) and --dsw-alias-* tokens.
    const STYLE = `
.hoshi-exp-page { padding: 32px 36px; overflow: auto; height: 100%; }
.hoshi-exp-section { display: flex; flex-direction: column; gap: 20px; max-width: 960px; color: var(--dsw-alias-label-primary); }
.hoshi-exp-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.hoshi-exp-title { margin: 0; font-size: 16px; font-weight: 500; line-height: 24px; }
.hoshi-exp-intro { margin: 0; font-size: 14px; color: var(--dsw-alias-label-tertiary); line-height: 22px; }
.hoshi-exp-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.hoshi-assets-tabs { max-width: 960px; margin-bottom: 20px; }
.hoshi-assets-panel { max-width: 960px; }
.hoshi-exp-tabs { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.hoshi-exp-tab { appearance: none; border: 0; border-radius: var(--dsw-radius-md); padding: 5px 10px;
  font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; background: transparent;
  color: var(--dsw-alias-label-tertiary); }
.hoshi-exp-tab[data-active='true'] { background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-primary); font-weight: 500; }
@media (hover: hover) { .hoshi-exp-tab:not([data-active='true']):hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); } }
.hoshi-exp-grid { list-style: none; margin: 0; padding: 0; display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 12px; }
.hoshi-exp-card { border: 0.5px solid var(--dsw-alias-settings-card-stroke); border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-settings-card-fill); display: flex; flex-direction: column;
  transition: border-color .16s, background .16s; overflow: hidden; }
@media (hover: hover) { .hoshi-exp-card:hover { background: var(--dsw-alias-interactive-bg-hover); } }
.hoshi-exp-cardBody { display: flex; flex-direction: column; gap: 10px; padding: 14px 16px 12px; min-height: 112px; }
.hoshi-exp-cardHead { display: flex; align-items: center; gap: 10px; }
.hoshi-exp-avatar { flex: none; width: 32px; height: 32px; border-radius: 50%; corner-shape: round;
  display: inline-flex; align-items: center; justify-content: center; font-size: 14px; font-weight: 600; color: #fff; }
.hoshi-exp-cardIdentity { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.hoshi-exp-cardName { font-size: 14px; font-weight: 600; line-height: 1.4; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.hoshi-exp-cardDesc { margin: 0; font-size: 12.5px; line-height: 1.55; color: var(--dsw-alias-label-secondary);
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; overflow-wrap: anywhere; }
.hoshi-exp-cardFoot { display: flex; align-items: center; gap: 6px; padding: 6px 10px;
  border-top: 0.5px solid var(--dsw-alias-border-l2); }
.hoshi-exp-footSpacer { flex: 1; }
.hoshi-exp-error { margin: 0; font-size: 12px; color: var(--dsw-alias-state-error-primary); }
.hoshi-exp-form { display: flex; flex-direction: column; gap: 14px; }
.hoshi-exp-dialog { width: min(480px, 100%); }
.hoshi-exp-modalFooter { justify-content: flex-end; }
.hoshi-exp-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.hoshi-exp-field label { font-size: 12px; font-weight: 500; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.hoshi-exp-field > span { width: 100%; box-sizing: border-box; }
.hoshi-exp-input { display: flex; width: 100%; box-sizing: border-box; height: 32px; }
.hoshi-exp-input input { font-size: 13px; }
.hoshi-exp-field select, .hoshi-exp-field textarea {
  font: inherit; font-size: 13px; padding: 6px 10px; border-radius: var(--dsw-radius-md);
  border: 0.5px solid var(--dsw-alias-border-l4); background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary); box-sizing: border-box; width: 100%; }
.hoshi-exp-field select { height: 32px; padding: 0 8px; }
.hoshi-exp-field select:focus, .hoshi-exp-field textarea:focus { outline: none; border-color: var(--dsw-alias-state-business-primary); }
.hoshi-exp-field textarea { resize: vertical; line-height: 20px; min-height: 96px; }
.hoshi-exp-select { appearance: none; display: flex; align-items: center; justify-content: space-between; gap: 8px;
  width: 100%; height: 32px; padding: 0 8px 0 10px; box-sizing: border-box; border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px; line-height: 20px; text-align: left; cursor: pointer; }
.hoshi-exp-select:hover { background: var(--dsw-alias-interactive-bg-hover); }
.hoshi-exp-select:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); }
.hoshi-exp-selectIcon { display: inline-flex; flex: none; color: var(--dsw-alias-label-tertiary); }
.hoshi-exp-control { display: inline-flex; }
.hoshi-exp-trigger { appearance: none; display: inline-flex; align-items: center; gap: 4px;
  min-width: 0; max-width: 220px; height: 28px; padding: 0 4px 0 8px; border: none;
  border-radius: var(--dsw-radius-sm); outline: none; background: transparent;
  color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 20px;
  font-weight: 500; cursor: pointer; }
.hoshi-exp-trigger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.hoshi-exp-trigger:focus-visible { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); }
.hoshi-exp-trigger:disabled { color: var(--dsw-alias-label-dimmed); cursor: default; }
.hoshi-exp-triggerIcon { display: inline-flex; flex: none; }
.hoshi-exp-triggerLabel { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hoshi-skill-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.hoshi-skill-search { width: min(100%, 360px); box-sizing: border-box; }
.hoshi-skill-grid { list-style: none; margin: 0; padding: 0; display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 12px; }
.hoshi-skill-card { border: 0.5px solid var(--dsw-alias-settings-card-stroke); border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-settings-card-fill); display: flex; flex-direction: column; overflow: hidden; }
.hoshi-skill-cardBody { display: flex; flex-direction: column; gap: 8px; padding: 14px 16px; flex: 1; }
.hoshi-skill-cardHead { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.hoshi-skill-name { font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }
.hoshi-skill-meta { font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.hoshi-skill-badges { display: flex; flex-wrap: wrap; gap: 6px; }
.hoshi-skill-badge { border-radius: var(--dsw-radius-sm); padding: 2px 6px; font-size: 11px;
  color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-module-platform); }
.hoshi-skill-action { display: flex; justify-content: flex-end; padding: 8px 12px;
  border-top: 0.5px solid var(--dsw-alias-border-l2); }
.hoshi-skill-status { font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.hoshi-skill-empty { padding: 20px; border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-tertiary); font-size: 13px; }
.hoshi-connector-head { display: flex; align-items: center; gap: 10px; }
.hoshi-connector-icon { flex: none; width: 36px; height: 36px; border-radius: var(--dsw-radius-md);
  display: inline-flex; align-items: center; justify-content: center; font-size: 18px;
  background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-primary); overflow: hidden; }
.hoshi-connector-icon img { width: 100%; height: 100%; object-fit: cover; }
.hoshi-connector-actions { display: flex; gap: 6px; align-items: center; }
`

    /** The sidebar entry glyph; the sidebar owns the button, label, and selected state. */
    function ExpertsPanelIcon({ size }) {
      return createElement(IconUsersOutlineRegular, { size })
    }

    function Avatar({ name, category }) {
      return createElement('span', {
        className: 'hoshi-exp-avatar',
        style: { background: colorFor(category) },
        'aria-hidden': true,
      }, (name ?? '?').slice(0, 1))
    }

    function ExpertControl({ sessionId, locked, t }) {
      const [experts, setExperts] = useState([])
      const [currentId, setCurrentId] = useState(null)
      const [open, setOpen] = useState(false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [query, setQuery] = useState('')

      const [retry, setRetry] = useState(0)
      const [loading, setLoading] = useState(true)
      useEffect(() => {
        let generation = 0
        const refresh = async () => {
          const attempt = ++generation
          setLoading(true)
          setError('')
          setOpen(false)
          setExperts([])
          setCurrentId(null)
          try {
            const session = await fetch('/hoshi/session', { credentials: 'same-origin', cache: 'no-store' })
            if (!session.ok) throw new Error('Session check failed')
            const state = await session.json()
            if (attempt !== generation) return
            if (state.loggedIn !== true) {
              setError(t('sessionPending'))
              return
            }
            const [expertBody, currentBody] = await Promise.all([
              expertApi('list'),
              expertApi('current', { sessionId }),
            ])
            if (attempt !== generation) return
            setExperts(expertBody?.experts ?? [])
            setCurrentId(currentBody?.expertId ?? null)
          } catch {
            if (attempt === generation) setError(t('loadFailed'))
          } finally {
            if (attempt === generation) setLoading(false)
          }
        }
        window.addEventListener('hoshi:workspace-ready', refresh)
        void refresh()
        return () => {
          generation++
          window.removeEventListener('hoshi:workspace-ready', refresh)
        }
      }, [sessionId, retry])

      const choose = async (id) => {
        if (busy || id === (currentId ?? '')) return
        setOpen(false)
        setBusy(true)
        setError('')
        try {
          if (!id) await expertApi('unbind', { sessionId })
          else await expertApi('bind', { sessionId, expertId: id })
          setCurrentId(id || null)
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          setBusy(false)
        }
      }

      const current = experts.find((item) => item.id === currentId)
      const normalizedQuery = query.trim().toLocaleLowerCase()
      const items = experts.filter((item) => item.enabled !== false
        && [item.name, item.description, item.category].some((value) =>
          typeof value === 'string' && value.toLocaleLowerCase().includes(normalizedQuery)))
        .map((item) => ({
          id: item.id,
          label: item.name,
          detail: item.description || undefined,
        }))
      return createElement('span', { className: 'hoshi-exp-control' },
        createElement(Menu, {
          open,
          items,
          selectedId: currentId ?? undefined,
          onSelect: (id) => {
            setQuery('')
            void choose(id === CLEAR_EXPERT_ID ? '' : id)
          },
          footer: currentId ? [{ id: CLEAR_EXPERT_ID, label: t('clearSelection') }] : undefined,
          onClose: () => {
            setOpen(false)
            setQuery('')
          },
          side: 'top',
          portal: true,
          search: {
            label: t('search'),
            clearLabel: t('clearSearch'),
            value: query,
            onChange: setQuery,
            emptyMessage: t('noResults'),
          },
          anchor: createElement('button', {
            type: 'button',
            className: 'hoshi-exp-trigger',
            'aria-label': t('expertMode', { name: current?.name || t('none') }),
            title: error || undefined,
            'aria-invalid': error ? 'true' : undefined,
            disabled: locked || busy || loading,
            onClick: () => {
              if (error) {
                setRetry(value => value + 1)
                return
              }
              if (open) setQuery('')
              setOpen(!open)
            },
          },
            createElement('span', { className: 'hoshi-exp-triggerIcon', 'aria-hidden': true },
              createElement(IconUsersOutlineRegular, { size: 14 })),
            createElement('span', { className: 'hoshi-exp-triggerLabel' }, current?.name || t('none')),
            createElement('span', { 'aria-hidden': true }, createElement(IconChevronDownOutlineRegular, { size: 14 }))),
        }),
        error ? createElement(Button, {
          variant: 'ghost', size: 'sm', disabled: busy || loading,
          onClick: () => setRetry(value => value + 1),
        }, error, ' · ', t('retry')) : null)
    }

    function ExpertSettings({ t }) {
      const [experts, setExperts] = useState([])
      const [error, setError] = useState('')
      const [tab, setTab] = useState('全部')
      const [editing, setEditing] = useState(undefined)
      const [categoryOpen, setCategoryOpen] = useState(false)
      const [draft, setDraft] = useState({ name: '', category: '研发', description: '', persona: '', enabled: true })

      const refresh = useCallback(async () => {
        setError('')
        try {
          const body = await expertApi('list')
          setExperts(body?.experts ?? [])
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }, [])

      useEffect(() => { void refresh() }, [refresh])

      const startCreate = () => {
        setDraft({ name: '', category: tab === '全部' ? '研发' : tab, description: '', persona: '', enabled: true })
        setEditing('new')
      }
      const startEdit = async (expert) => {
        setError('')
        try {
          const body = await expertApi('get', { id: expert.id })
          const detail = body?.expert
          if (!detail) throw new Error(t('loadFailed'))
          setDraft({
            name: detail.name, category: detail.category, description: detail.description ?? '',
            persona: detail.definition?.persona ?? '', enabled: detail.enabled,
          })
          setEditing(detail.id)
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }
      const save = async () => {
        setError('')
        const input = {
          name: draft.name,
          category: draft.category,
          description: draft.description,
          definition: { persona: draft.persona },
          enabled: draft.enabled,
        }
        try {
          if (editing === 'new') await expertApi('create', { input })
          else await expertApi('update', { id: editing, patch: input })
          setEditing(undefined)
          await refresh()
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }
      const remove = async (id) => {
        setError('')
        try {
          await expertApi('delete', { id })
          await refresh()
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }

      const tabs = ['全部', ...CATEGORIES]
      const shown = tab === '全部' ? experts : experts.filter((item) => item.category === tab)

      return createElement('div', { className: 'hoshi-exp-section' },
          createElement('div', { className: 'hoshi-exp-head' },
            createElement('div', null,
              createElement('h2', { className: 'hoshi-exp-title' }, t('title')),
              createElement('p', { className: 'hoshi-exp-intro' }, t('intro'))),
            createElement('div', { className: 'hoshi-exp-toolbar' },
              createElement(Button, { variant: 'primary', size: 'sm', icon: createElement(IconPlusOutlineRegular, { size: 14 }), onClick: startCreate }, t('new')))),
          createElement('div', { className: 'hoshi-exp-tabs' },
            tabs.map((name) => createElement('button', {
              key: name, type: 'button', className: 'hoshi-exp-tab',
              'data-active': tab === name ? 'true' : undefined,
              onClick: () => setTab(name),
            }, name === '全部' ? t('all') : name))),
          error ? createElement('p', { className: 'hoshi-exp-error' }, error) : null,
          createElement('ul', { className: 'hoshi-exp-grid' },
            shown.map((expert) => createElement('li', { key: expert.id, className: 'hoshi-exp-card' },
              createElement('div', { className: 'hoshi-exp-cardBody' },
                createElement('div', { className: 'hoshi-exp-cardHead' },
                  createElement(Avatar, { name: expert.name, category: expert.category }),
                  createElement('div', { className: 'hoshi-exp-cardIdentity' },
                    createElement('span', { className: 'hoshi-exp-cardName' }, expert.name),
                    createElement('span', null,
                      createElement(Tag, { tone: expert.origin === 'system' ? 'neutral' : 'info' },
                        expert.origin === 'system' ? t('system') : t('personal'))))),
                createElement('p', { className: 'hoshi-exp-cardDesc' }, expert.description || expert.definition?.persona || '')),
              createElement('div', { className: 'hoshi-exp-cardFoot' },
                createElement(Tag, { tone: 'quiet' }, expert.category),
                createElement('span', { className: 'hoshi-exp-footSpacer' }),
                expert.origin === 'system' ? null : createElement('div', { className: 'hoshi-exp-actions' },
                  createElement(Button, { variant: 'ghost', size: 'sm', icon: createElement(IconEditOutlineRegular, { size: 14 }), onClick: () => startEdit(expert) }, t('edit')),
                  createElement(Button, { variant: 'ghost', size: 'sm', icon: createElement(IconTrashOutlineRegular, { size: 14 }), onClick: () => void remove(expert.id) }, t('delete')))))),
            shown.length === 0 ? createElement('li', { className: 'hoshi-exp-intro' }, t('empty')) : null),
          createElement(Modal, {
            open: editing !== undefined,
            onClose: () => { setCategoryOpen(false); setEditing(undefined) },
            title: editing === 'new' ? t('new') : t('edit'),
            closeLabel: t('cancel'),
            className: 'hoshi-exp-dialog',
            footer: createElement('div', { className: 'hoshi-exp-toolbar hoshi-exp-modalFooter' },
              createElement(Button, { variant: 'primary', size: 'sm', onClick: () => void save() }, t('save')),
              createElement(Button, { variant: 'ghost', size: 'sm', onClick: () => setEditing(undefined) }, t('cancel'))),
          },
            createElement('div', { className: 'hoshi-exp-form' },
              createElement('div', { className: 'hoshi-exp-field' },
                createElement('label', null, t('name')),
                createElement(Input, { className: 'hoshi-exp-input', value: draft.name, onChange: (e) => setDraft({ ...draft, name: e.target.value }) })),
              createElement('div', { className: 'hoshi-exp-field' },
                createElement('label', null, t('category')),
                createElement(Menu, {
                  open: categoryOpen,
                  items: CATEGORIES.map((name) => ({ id: name, label: name })),
                  selectedId: draft.category,
                  onSelect: (id) => {
                    setDraft((current) => ({ ...current, category: id }))
                    setCategoryOpen(false)
                  },
                  onClose: () => setCategoryOpen(false),
                  portal: true,
                  minWidthFromAnchor: true,
                  anchor: createElement('button', {
                    type: 'button',
                    className: 'hoshi-exp-select',
                    'aria-haspopup': 'listbox',
                    'aria-expanded': categoryOpen,
                    onClick: () => setCategoryOpen(!categoryOpen),
                  },
                    createElement('span', null, draft.category),
                    createElement('span', { className: 'hoshi-exp-selectIcon', 'aria-hidden': true },
                      createElement(IconChevronDownOutlineRegular, { size: 14 }))),
                })),
              createElement('div', { className: 'hoshi-exp-field' },
                createElement('label', null, t('description')),
                createElement(Input, { className: 'hoshi-exp-input', value: draft.description, onChange: (e) => setDraft({ ...draft, description: e.target.value }) })),
              createElement('div', { className: 'hoshi-exp-field' },
                createElement('label', null, t('persona')),
                createElement('textarea', { rows: 8, value: draft.persona, onChange: (e) => setDraft({ ...draft, persona: e.target.value }) })),
            ),
        ),
      )
    }

    function SkillsSettings({ t }) {
      const [tab, setTab] = useState('mine')
      const [localSkills, setLocalSkills] = useState([])
      const [marketSkills, setMarketSkills] = useState([])
      const [syncStatus, setSyncStatus] = useState(undefined)
      const [busySlug, setBusySlug] = useState('')
      const [query, setQuery] = useState('')
      const [error, setError] = useState('')

      const refresh = useCallback(async () => {
        try {
          const body = await skillApi('view')
          setLocalSkills(body?.localSkills ?? [])
          setMarketSkills(body?.marketSkills ?? [])
          setSyncStatus(body?.syncStatus)
          setError(body?.marketError ?? '')
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }, [])

      useEffect(() => { void refresh() }, [refresh])

      const install = async (slug) => {
        setBusySlug(slug)
        setError('')
        try {
          await skillApi('install', { slug })
          await refresh()
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          setBusySlug('')
        }
      }

      const normalizedQuery = query.trim().toLocaleLowerCase()
      const matches = (skill) => [skill.name, skill.description, skill.category, skill.slug]
        .some(value => typeof value === 'string' && value.toLocaleLowerCase().includes(normalizedQuery))
      const localCards = localSkills.filter(matches).map(skill => {
        const managed = marketSkills.find(item => item.slug === skill.managedSlug)
        return createElement('li', { className: 'hoshi-skill-card', key: `${skill.source}:${skill.name}` },
          createElement('div', { className: 'hoshi-skill-cardBody' },
            createElement('div', { className: 'hoshi-skill-cardHead' },
              createElement('span', { className: 'hoshi-skill-name' }, skill.name)),
            createElement('p', { className: 'hoshi-exp-cardDesc' }, skill.description || t('noSkillDescription')),
            createElement('span', { className: 'hoshi-skill-meta' },
              managed?.installedVersion || skill.managedVersion
                ? t('installedVersion', { version: managed?.installedVersion ?? skill.managedVersion })
                : t('localSkill'))))
      })
      const marketCards = marketSkills.filter(matches).map(skill => {
        const installed = skill.installedVersion === skill.version
        const actionLabel = skill.installConflict ? t('skillConflict')
          : busySlug === skill.slug ? t('working')
          : skill.updateAvailable ? t('update')
            : installed ? t('installed') : t('install')
        return createElement('li', { className: 'hoshi-skill-card', key: skill.slug },
          createElement('div', { className: 'hoshi-skill-cardBody' },
            createElement('div', { className: 'hoshi-skill-cardHead' },
              createElement('span', { className: 'hoshi-skill-name' }, skill.name),
              createElement('span', { className: 'hoshi-skill-badge' }, skill.builtin ? t('builtinSkill') : t('marketSkill'))),
            createElement('p', { className: 'hoshi-exp-cardDesc' }, skill.description || t('noSkillDescription')),
            createElement('div', { className: 'hoshi-skill-badges' },
              createElement('span', { className: 'hoshi-skill-badge' }, skill.category || t('uncategorized')),
              createElement('span', { className: 'hoshi-skill-badge' }, `v${skill.version}`),
              skill.installedVersion ? createElement('span', { className: 'hoshi-skill-badge' },
                t('installedVersion', { version: skill.installedVersion })) : null)),
          skill.installConflict ? createElement('p', { className: 'hoshi-exp-error' }, t('skillConflictDescription')) : null,
          createElement('div', { className: 'hoshi-skill-action' },
            createElement(Button, {
              variant: installed && !skill.updateAvailable ? 'ghost' : 'primary',
              size: 'sm',
              disabled: busySlug !== '' || skill.installConflict || (installed && !skill.updateAvailable),
              onClick: () => void install(skill.slug),
            }, actionLabel)))
      })
      const items = [
        { value: 'mine', label: t('mySkills'), id: 'hoshi-skills-tab-mine', panelId: 'hoshi-skills-panel-mine' },
        { value: 'market', label: t('skillMarket'), id: 'hoshi-skills-tab-market', panelId: 'hoshi-skills-panel-market' },
      ]
      const activeItem = items.find(item => item.value === tab) ?? items[0]

      return createElement('div', { className: 'hoshi-exp-section' },
        createElement('div', { className: 'hoshi-exp-head' },
          createElement('div', null,
            createElement('h2', { className: 'hoshi-exp-title' }, t('skillsTitle')),
            createElement('p', { className: 'hoshi-exp-intro' }, t('skillsIntro')))),
        error ? createElement('p', { className: 'hoshi-exp-error', role: 'alert' }, error) : null,
        syncStatus?.errors?.map((item, index) => createElement('p', {
          className: 'hoshi-exp-error', role: 'status', key: `${item.slug ?? 'catalog'}:${index}`,
        }, item.slug ? `${item.slug}: ${item.message}` : item.message)),
        createElement(SegmentedTabs, {
          items,
          value: tab,
          onChange: setTab,
          label: t('skillViews'),
          size: 'sm',
        }),
        createElement('div', { className: 'hoshi-skill-toolbar' },
          createElement(Input, {
            className: 'hoshi-skill-search',
            value: query,
            onChange: event => setQuery(event.target.value),
            placeholder: t('searchSkills'),
            'aria-label': t('searchSkills'),
          })),
        createElement('section', {
          id: activeItem.panelId,
          role: 'tabpanel',
          'aria-labelledby': activeItem.id,
          tabIndex: 0,
        }, activeItem.value === 'mine'
          ? localCards.length > 0
            ? createElement('ul', { className: 'hoshi-skill-grid' }, localCards)
            : createElement('div', { className: 'hoshi-skill-empty' }, t('noLocalSkills'))
          : marketCards.length > 0
            ? createElement('ul', { className: 'hoshi-skill-grid' }, marketCards)
            : createElement('div', { className: 'hoshi-skill-empty' }, t('noMarketSkills'))))
    }

    function ConnectorsSettings({ t }) {
      const [connectors, setConnectors] = useState([])
      const [busySlug, setBusySlug] = useState('')
      const [query, setQuery] = useState('')
      const [error, setError] = useState('')
      const [restartNeeded, setRestartNeeded] = useState(false)

      const refresh = useCallback(async () => {
        try {
          const body = await connectorApi('view')
          setConnectors(body?.connectors ?? [])
          setError(body?.marketError || body?.pluginError || '')
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }, [])

      useEffect(() => { void refresh() }, [refresh])

      const act = async (action, slug) => {
        setBusySlug(slug)
        setError('')
        try {
          const body = await connectorApi(action, { slug })
          if (body?.change?.application === 'restart-required') setRestartNeeded(true)
          await refresh()
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          setBusySlug('')
        }
      }

      const normalizedQuery = query.trim().toLocaleLowerCase()
      const matches = (connector) => [connector.name, connector.description, connector.category, connector.slug]
        .some(value => typeof value === 'string' && value.toLocaleLowerCase().includes(normalizedQuery))
      const statusLabel = (status) => t({
        missing: 'connectorStatusMissing',
        installed: 'connectorStatusInstalled',
        enabled: 'connectorStatusEnabled',
        blocked: 'connectorStatusBlocked',
      }[status] ?? 'connectorStatusMissing')

      const cards = connectors.filter(matches).map(connector => {
        const isIconUrl = /^https?:\/\//u.test(connector.icon)
        const busy = busySlug === connector.slug
        const actions = []
        if (connector.policy !== 'blocked') {
          if (connector.status === 'missing') {
            actions.push(createElement(Button, {
              key: 'install', variant: 'primary', size: 'sm',
              disabled: busySlug !== '', onClick: () => void act('install', connector.slug),
            }, busy ? t('working') : t('install')))
          } else {
            if (connector.status === 'installed') {
              actions.push(createElement(Button, {
                key: 'enable', variant: 'primary', size: 'sm',
                disabled: busySlug !== '', onClick: () => void act('enable', connector.slug),
              }, busy ? t('working') : t('connectorEnable')))
            } else if (connector.status === 'enabled') {
              actions.push(createElement(Button, {
                key: 'disable', variant: 'ghost', size: 'sm',
                disabled: busySlug !== '', onClick: () => void act('disable', connector.slug),
              }, busy ? t('working') : t('connectorDisable')))
            }
            if (connector.policy !== 'required') {
              actions.push(createElement(Button, {
                key: 'uninstall', variant: 'ghost', size: 'sm',
                disabled: busySlug !== '', onClick: () => void act('uninstall', connector.slug),
              }, t('connectorUninstall')))
            }
          }
        }
        return createElement('li', { className: 'hoshi-skill-card', key: connector.slug },
          createElement('div', { className: 'hoshi-skill-cardBody' },
            createElement('div', { className: 'hoshi-connector-head' },
              createElement('span', { className: 'hoshi-connector-icon', 'aria-hidden': true },
                isIconUrl ? createElement('img', { src: connector.icon, alt: '' }) : (connector.icon || connector.name.slice(0, 1))),
              createElement('span', { className: 'hoshi-skill-name' }, connector.name)),
            createElement('p', { className: 'hoshi-exp-cardDesc' }, connector.description || t('noSkillDescription')),
            createElement('div', { className: 'hoshi-skill-badges' },
              connector.category ? createElement('span', { className: 'hoshi-skill-badge' }, connector.category) : null,
              createElement('span', { className: 'hoshi-skill-badge' }, `v${connector.version}`),
              createElement('span', { className: 'hoshi-skill-badge' }, statusLabel(connector.status)),
              connector.policy === 'required' ? createElement('span', { className: 'hoshi-skill-badge' }, t('connectorRequired')) : null,
              connector.requiresAccount ? createElement('span', { className: 'hoshi-skill-badge' }, t('connectorAccountRequired')) : null)),
          actions.length > 0 ? createElement('div', { className: 'hoshi-skill-action' },
            createElement('div', { className: 'hoshi-connector-actions' }, actions)) : null)
      })

      return createElement('div', { className: 'hoshi-exp-section' },
        createElement('div', { className: 'hoshi-exp-head' },
          createElement('div', null,
            createElement('h2', { className: 'hoshi-exp-title' }, t('connectorsTitle')),
            createElement('p', { className: 'hoshi-exp-intro' }, t('connectorsIntro')))),
        restartNeeded ? createElement('p', { className: 'hoshi-skill-status', role: 'status' }, t('connectorRestartHint')) : null,
        error ? createElement('p', { className: 'hoshi-exp-error', role: 'alert' }, error) : null,
        createElement('div', { className: 'hoshi-skill-toolbar' },
          createElement(Input, {
            className: 'hoshi-skill-search',
            value: query,
            onChange: event => setQuery(event.target.value),
            placeholder: t('searchConnectors'),
            'aria-label': t('searchConnectors'),
          })),
        cards.length > 0
          ? createElement('ul', { className: 'hoshi-skill-grid' }, cards)
          : createElement('div', { className: 'hoshi-skill-empty' }, t('noConnectors')))
    }

    function PluginsSettings({ t }) {
      const [plugins, setPlugins] = useState([])
      const [busyName, setBusyName] = useState('')
      const [query, setQuery] = useState('')
      const [error, setError] = useState('')
      const refresh = useCallback(async () => {
        try {
          const body = await pluginApi('view')
          setPlugins(body?.plugins ?? [])
          setError('')
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }, [])
      useEffect(() => { void refresh() }, [refresh])
      const act = async (action, name) => {
        setBusyName(name)
        setError('')
        try {
          await pluginApi(action, { name })
          await refresh()
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          setBusyName('')
        }
      }
      const normalizedQuery = query.trim().toLocaleLowerCase()
      const cards = plugins.filter(plugin => [plugin.name, plugin.description, plugin.version]
        .some(value => typeof value === 'string' && value.toLocaleLowerCase().includes(normalizedQuery)))
        .map(plugin => {
          const busy = busyName === plugin.name
          const actions = []
          if (!plugin.installed || !plugin.enabled) {
            actions.push(createElement(Button, {
              key: 'install', variant: 'primary', size: 'sm', disabled: busyName !== '',
              onClick: () => void act('install', plugin.name),
            }, busy ? t('pluginWorking') : t('pluginInstall')))
          }
          if (plugin.installed && !plugin.required) {
            actions.push(createElement(Button, {
              key: 'uninstall', variant: 'ghost', size: 'sm', disabled: busyName !== '',
              onClick: () => void act('uninstall', plugin.name),
            }, busy ? t('pluginWorking') : t('pluginUninstall')))
          }
          return createElement('li', { className: 'hoshi-skill-card', key: plugin.name },
            createElement('div', { className: 'hoshi-skill-cardBody' },
              createElement('div', { className: 'hoshi-skill-cardHead' },
                createElement('span', { className: 'hoshi-skill-name' }, plugin.name)),
              createElement('p', { className: 'hoshi-exp-cardDesc' }, plugin.description || t('pluginNoDescription')),
              createElement('div', { className: 'hoshi-skill-badges' },
                createElement('span', { className: 'hoshi-skill-badge' }, `v${plugin.version}`),
                createElement('span', { className: 'hoshi-skill-badge' }, plugin.required ? t('pluginRequired') : plugin.installed ? t('pluginInstalled') : t('pluginAvailable')))),
            actions.length > 0 ? createElement('div', { className: 'hoshi-skill-action' },
              createElement('div', { className: 'hoshi-connector-actions' }, actions)) : null)
        })
      return createElement('div', { className: 'hoshi-exp-section' },
        createElement('div', { className: 'hoshi-exp-head' }, createElement('div', null,
          createElement('h2', { className: 'hoshi-exp-title' }, t('pluginsTitle')),
          createElement('p', { className: 'hoshi-exp-intro' }, t('pluginsIntro')))),
        error ? createElement('p', { className: 'hoshi-exp-error', role: 'alert' }, error) : null,
        createElement('div', { className: 'hoshi-skill-toolbar' }, createElement(Input, {
          className: 'hoshi-skill-search', value: query, onChange: event => setQuery(event.target.value),
          placeholder: t('searchPlugins'), 'aria-label': t('searchPlugins'),
        })),
        cards.length > 0 ? createElement('ul', { className: 'hoshi-skill-grid' }, cards) :
          createElement('div', { className: 'hoshi-skill-empty' }, t('noPlugins')))
    }

    function AssetsPage({ t }) {
      const [activeTab, setActiveTab] = useState('experts')
      const items = [
        { value: 'experts', label: t('expertsTab'), id: 'hoshi-assets-tab-experts', panelId: 'hoshi-assets-panel-experts' },
        { value: 'skills', label: t('skillsTab'), id: 'hoshi-assets-tab-skills', panelId: 'hoshi-assets-panel-skills' },
        { value: 'connectors', label: t('connectorsTab'), id: 'hoshi-assets-tab-connectors', panelId: 'hoshi-assets-panel-connectors' },
        { value: 'plugins', label: t('pluginsTab'), id: 'hoshi-assets-tab-plugins', panelId: 'hoshi-assets-panel-plugins' },
      ]
      const activeItem = items.find((item) => item.value === activeTab) ?? items[0]
      return createElement('div', { className: 'hoshi-exp-page' },
        createElement(SegmentedTabs, {
          items,
          value: activeTab,
          onChange: setActiveTab,
          label: t('assetTabs'),
          size: 'sm',
          className: 'hoshi-assets-tabs',
        }),
        createElement('section', {
          id: activeItem.panelId,
          role: 'tabpanel',
          'aria-labelledby': activeItem.id,
          tabIndex: 0,
          className: 'hoshi-assets-panel',
        }, activeTab === 'experts'
          ? createElement(ExpertSettings, { t })
          : activeTab === 'skills'
            ? createElement(SkillsSettings, { t })
            : activeTab === 'connectors'
              ? createElement(ConnectorsSettings, { t })
              : createElement(PluginsSettings, { t })),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(LOCALE)
        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register({
            name: 'conversation.input.left',
            id: 'hoshi-expert-control',
            locale: LOCALE,
            inject: (sessionId) => ({ sessionId }),
          }, ExpertControl))

        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-hoshi-experts', '')
          style.textContent = STYLE
          document.head.append(style)
          return () => { style.remove() }
        }, 'hoshi-experts-client: styles')
        ctx.effect(() => ctx.locale.register(LOCALE, {
          en: {
            panel: 'Experts & capabilities', assetTabs: 'Experts, skills, connectors, and plugins',
            expertsTab: 'Experts', skillsTab: 'Skills', connectorsTab: 'Connectors', pluginsTab: 'Plugins',
            pluginsTitle: 'Plugins', pluginsIntro: 'Install plugins from your enterprise market.',
            searchPlugins: 'Search plugins', noPlugins: 'No plugins are available right now.',
            pluginAvailable: 'Available', pluginInstalled: 'Installed', pluginRequired: 'Required by organization',
            pluginInstall: 'Install', pluginUninstall: 'Uninstall', pluginWorking: 'Working…',
            pluginNoDescription: 'No description provided.',
            skillsTitle: 'Skills', skillsIntro: 'Manage user skills and install skills from your market.',
            mySkills: 'My skills', skillMarket: 'market', skillViews: 'Skill views',
            searchSkills: 'Search skills',
            noLocalSkills: 'No user-level skills found. Workspace skills are intentionally not listed here.',
            noMarketSkills: 'No skills are currently available in the market.',
            noSkillDescription: 'No description provided.', localSkill: 'Installed locally',
            installedVersion: 'Installed v{version}', builtinSkill: 'Built-in', marketSkill: 'Market',
            uncategorized: 'Uncategorized', install: 'Install', update: 'Update',
            installed: 'Installed', working: 'Working…',
            skillConflict: 'Local conflict',
            skillConflictDescription: 'A same-name local skill or inconsistent local/market version needs attention; files were not overwritten.',
            connectorsTitle: 'Connectors', connectorsIntro: 'Install and manage enterprise connectors.',
            searchConnectors: 'Search connectors', noConnectors: 'No connectors are available right now.',
            connectorStatusMissing: 'Not installed', connectorStatusInstalled: 'Disabled',
            connectorStatusEnabled: 'Enabled', connectorStatusBlocked: 'Blocked by policy',
            connectorRequired: 'Required', connectorAccountRequired: 'Account required',
            connectorEnable: 'Enable', connectorDisable: 'Disable', connectorUninstall: 'Uninstall',
            connectorRestartHint: 'Some changes take effect after restarting the app.',
            title: 'Experts', intro: 'Reusable personas available in your conversations.',
            all: 'All', new: 'New expert', name: 'Name',
            category: 'Category', description: 'Description',
            system: 'System', personal: 'Personal', persona: 'Persona prompt',
            save: 'Save', cancel: 'Cancel', edit: 'Edit', delete: 'Delete',
            empty: 'No experts in this category',
            none: 'No expert', expertMode: 'Expert: {name}',
            loadFailed: 'Could not load experts',
            sessionPending: 'Waiting for sign-in', retry: 'Retry',
            search: 'Search experts', clearSearch: 'Clear search', noResults: 'No matching experts',
            clearSelection: 'Cancel expert selection',
          },
          zh: {
            panel: '专家与能力', assetTabs: '专家、技能、连接器与插件',
            expertsTab: '专家', skillsTab: '技能', connectorsTab: '连接器', pluginsTab: '插件',
            pluginsTitle: '插件市场', pluginsIntro: '从企业内网市场安装插件。',
            searchPlugins: '搜索插件', noPlugins: '暂时没有可用插件。',
            pluginAvailable: '可安装', pluginInstalled: '已安装', pluginRequired: '组织必装',
            pluginInstall: '安装', pluginUninstall: '卸载', pluginWorking: '处理中…',
            pluginNoDescription: '暂无描述。',
            skillsTitle: '技能', skillsIntro: '管理用户技能，并从技能市场安装。',
            mySkills: '我的技能', skillMarket: '技能市场', skillViews: '技能视图',
            searchSkills: '搜索技能',
            noLocalSkills: '未发现用户级技能。',
            noMarketSkills: '技能市场暂时没有可用技能。',
            noSkillDescription: '暂无描述。', localSkill: '本机技能',
            installedVersion: '已安装 v{version}', builtinSkill: '内置', marketSkill: '市场',
            uncategorized: '未分类', install: '安装', update: '更新',
            installed: '已安装', working: '处理中…',
            skillConflict: '本机冲突',
            skillConflictDescription: '发现同名本机技能或本地/市场版本冲突，未覆盖现有文件。',
            connectorsTitle: '连接器', connectorsIntro: '安装和管理企业连接器。',
            searchConnectors: '搜索连接器', noConnectors: '暂时没有可用的连接器。',
            connectorStatusMissing: '未安装', connectorStatusInstalled: '已停用',
            connectorStatusEnabled: '已启用', connectorStatusBlocked: '企业禁用',
            connectorRequired: '必装', connectorAccountRequired: '需连接账号',
            connectorEnable: '启用', connectorDisable: '停用', connectorUninstall: '卸载',
            connectorRestartHint: '部分更改将在重启应用后生效。',
            title: '专家', intro: '可在对话中复用的人物角色，按领域分类管理。',
            all: '全部', new: '新建专家', name: '名称',
            category: '领域', description: '描述',
            system: '系统', personal: '个人', persona: '人设提示词',
            save: '保存', cancel: '取消', edit: '编辑', delete: '删除',
            empty: '该领域暂无专家',
            none: '未选择专家', expertMode: '专家：{name}',
            loadFailed: '专家列表加载失败',
            sessionPending: '等待登录', retry: '重试',
            search: '搜索专家', clearSearch: '清除搜索', noResults: '没有匹配的专家',
            clearSelection: '取消专家选择',
          },
        }), 'hoshi-experts-client: dictionaries')
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID, locale: LOCALE }, AssetsPage))
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 20,
            label: () => t('panel'),
            locale: LOCALE,
          }, ExpertsPanelIcon))
      },
    }
  },
})
