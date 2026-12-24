/** Hoshi experts UI: sidebar card-grid catalog for managing server-side experts. */
window.__ModuleLoader__.load({
  id: '@deepseek-ai/hoshi-experts-client',
  factory(require) {
    const { createElement, useCallback, useEffect, useState } = require('react')
    const {
      Button, Input, Menu, Modal, Tag,
      IconPlusOutlineRegular, IconChevronDownOutlineRegular,
      IconEditOutlineRegular, IconTrashOutlineRegular,
      IconUsersOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives/client')
    const LOCALE = 'hoshiExperts'
    const PANEL_ID = 'hoshi-experts'
    const EXPERT_PATH = '/api/hoshi-experts'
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
.hoshi-exp-field { display: flex; flex-direction: column; gap: 6px; }
.hoshi-exp-field label { font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.hoshi-exp-field > span { width: 100%; }
.hoshi-exp-field select, .hoshi-exp-field textarea {
  font: inherit; font-size: 13px; padding: 7px 10px; border-radius: var(--dsw-radius-md);
  border: 0.5px solid var(--dsw-alias-border-l4); background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary); box-sizing: border-box; width: 100%; }
.hoshi-exp-field select { height: 32px; }
.hoshi-exp-field textarea { resize: vertical; line-height: 1.5; }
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

      useEffect(() => {
        let alive = true
        void (async () => {
          try {
            const [expertBody, currentBody] = await Promise.all([
              expertApi('list'),
              expertApi('current', { sessionId }),
            ])
            if (!alive) return
            setExperts(expertBody?.experts ?? [])
            setCurrentId(currentBody?.expertId ?? null)
          } catch {
            if (alive) setError(t('loadFailed'))
          }
        })()
        return () => { alive = false }
      }, [sessionId])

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
            disabled: locked || busy,
            onClick: () => {
              if (open) setQuery('')
              setOpen(!open)
            },
          },
            createElement('span', { className: 'hoshi-exp-triggerIcon', 'aria-hidden': true },
              createElement(IconUsersOutlineRegular, { size: 14 })),
            createElement('span', { className: 'hoshi-exp-triggerLabel' }, current?.name || t('none')),
            createElement('span', { 'aria-hidden': true }, createElement(IconChevronDownOutlineRegular, { size: 14 }))),
        }),
        error ? createElement('span', { className: 'hoshi-exp-error', role: 'status' }, error) : null)
    }

    function ExpertSettings({ t }) {
      const [experts, setExperts] = useState([])
      const [error, setError] = useState('')
      const [tab, setTab] = useState('全部')
      const [editing, setEditing] = useState(undefined)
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

      return createElement('div', { className: 'hoshi-exp-page' },
        createElement('div', { className: 'hoshi-exp-section' },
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
            onClose: () => setEditing(undefined),
            title: editing === 'new' ? t('new') : t('edit'),
            closeLabel: t('cancel'),
            footer: createElement('div', { className: 'hoshi-exp-toolbar' },
              createElement(Button, { variant: 'primary', size: 'sm', onClick: () => void save() }, t('save')),
              createElement(Button, { variant: 'ghost', size: 'sm', onClick: () => setEditing(undefined) }, t('cancel'))),
          },
            createElement('div', { className: 'hoshi-exp-form' },
              createElement('div', { className: 'hoshi-exp-field' },
                createElement('label', null, t('name')),
                createElement(Input, { value: draft.name, onChange: (e) => setDraft({ ...draft, name: e.target.value }) })),
              createElement('div', { className: 'hoshi-exp-field' },
                createElement('label', null, t('category')),
                createElement('select', { value: draft.category, onChange: (e) => setDraft({ ...draft, category: e.target.value }) },
                  CATEGORIES.map((name) => createElement('option', { key: name, value: name }, name)))),
              createElement('div', { className: 'hoshi-exp-field' },
                createElement('label', null, t('description')),
                createElement(Input, { value: draft.description, onChange: (e) => setDraft({ ...draft, description: e.target.value }) })),
              createElement('div', { className: 'hoshi-exp-field' },
                createElement('label', null, t('persona')),
                createElement('textarea', { rows: 8, value: draft.persona, onChange: (e) => setDraft({ ...draft, persona: e.target.value }) })),
            ),
        ),
        ),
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
            panel: 'Experts', title: 'Experts', intro: 'Reusable personas available in your conversations.',
            all: 'All', new: 'New expert', name: 'Name',
            category: 'Category', description: 'Description',
            system: 'System', personal: 'Personal', persona: 'Persona prompt',
            save: 'Save', cancel: 'Cancel', edit: 'Edit', delete: 'Delete',
            empty: 'No experts in this category',
            none: 'No expert', expertMode: 'Expert: {name}',
            loadFailed: 'Could not load experts',
            search: 'Search experts', clearSearch: 'Clear search', noResults: 'No matching experts',
            clearSelection: 'Cancel expert selection',
          },
          zh: {
            panel: '专家', title: '专家', intro: '可在对话中复用的人物角色，按领域分类管理。',
            all: '全部', new: '新建专家', name: '名称',
            category: '领域', description: '描述',
            system: '系统', personal: '个人', persona: '人设提示词',
            save: '保存', cancel: '取消', edit: '编辑', delete: '删除',
            empty: '该领域暂无专家',
            none: '未选择专家', expertMode: '专家：{name}',
            loadFailed: '专家列表加载失败',
            search: '搜索专家', clearSearch: '清除搜索', noResults: '没有匹配的专家',
            clearSelection: '取消专家选择',
          },
        }), 'hoshi-experts-client: dictionaries')
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID, locale: LOCALE }, ExpertSettings))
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
