/** Experts client bundle: sidebar entry and main catalog page registration. */

import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const bundlePath = new URL('../experts-client/client.js', import.meta.url)

interface ClientContext {
  locale: {
    register: (id: string, dict: unknown) => void
    bind: (id: string) => (key: string) => string
  }
  slots: {
    inject: (slot: string, factory: () => unknown) => void
    register: (options: Record<string, unknown>, component: unknown) => () => void
  }
  commandUi: { register: ReturnType<typeof vi.fn> }
  effect: (fn: (ctx?: ClientContext) => unknown, name?: string) => void
  get: (name: string) => unknown
}

interface ModuleDefinition {
  id: string
  factory: (require: (name: string) => unknown) => {
    inject: string[]
    apply: (ctx: ClientContext) => void
  }
}

interface LoadedBundle {
  id: string
  inject: string[]
  apply: (ctx: ClientContext) => void
  fetchMock: ReturnType<typeof vi.fn>
  segmentedTabs: UiComponent
  events: EventTarget
  mount: () => () => void
  setters: ReturnType<typeof vi.fn>[]
}

interface UiElement {
  type: unknown
  props: Record<string, unknown>
}

type UiComponent = (props: Record<string, unknown>) => unknown

function loadBundle(stateValues: unknown[] = []): LoadedBundle {
  let loaded: ModuleDefinition | undefined
  const fetchMock = vi.fn()
  let stateIndex = 0
  const window = Object.assign(new EventTarget(), { __ModuleLoader__: { load: (value: ModuleDefinition) => { loaded = value } } })
  const setters: ReturnType<typeof vi.fn>[] = []
  let mount!: () => () => void
  const react = {
    createElement: vi.fn((...args: unknown[]) => ({
      type: args[0],
      props: {
        ...(typeof args[1] === 'object' && args[1] !== null ? args[1] as Record<string, unknown> : {}),
        children: args.slice(2),
      },
    })),
    useCallback: (fn: unknown) => fn,
    useEffect: (effect: () => () => void) => { mount = effect },
    useState: (initial: unknown) => {
      const index = stateIndex++
      const setter = vi.fn()
      setters.push(setter)
      return [index < stateValues.length ? stateValues[index] : initial, setter]
    },
  }
  const segmentedTabs: UiComponent = () => null
  const primitives = {
    Button: () => null,
    Input: () => null,
    Menu: () => null,
    Modal: () => null,
    Tag: () => null,
    SegmentedTabs: segmentedTabs,
    IconPlusOutlineRegular: () => null,
    IconChevronDownOutlineRegular: () => null,
    IconEditOutlineRegular: () => null,
    IconTrashOutlineRegular: () => null,
    IconUsersOutlineRegular: () => null,
  }
  runInNewContext(readFileSync(bundlePath, 'utf8'), {
    window,
    fetch: fetchMock,
    document: { head: { append: vi.fn() }, createElement: vi.fn(() => ({ setAttribute: vi.fn(), remove: vi.fn() })) },
    console,
  })
  const module = loaded!.factory((name: string) => {
    if (name === 'react') return react
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return primitives
    throw new Error(`unexpected require ${name}`)
  })
  return { ...module, id: loaded!.id, fetchMock, segmentedTabs, events: window, mount: () => mount(), setters }
}

function clientContext() {
  const registrations: { name: string; options: Record<string, unknown>; component: unknown }[] = []
  const effects: ((ctx?: ClientContext) => unknown)[] = []
  const locales: Record<string, unknown> = {}
  const ctx: ClientContext = {
    locale: {
      register: (id: string, dict: unknown) => { locales[id] = dict },
      bind: () => (key: string) => key,
    },
    slots: {
      inject: (_slot: string, factory: () => unknown) => { factory() },
      register: (options: Record<string, unknown>, component: unknown) => {
        registrations.push({ name: String(options.name), options, component })
        return () => {}
      },
    },
    commandUi: { register: vi.fn(() => () => {}) },
    effect: (fn: (ctx?: ClientContext) => unknown) => { effects.push(fn) },
    get: () => undefined,
  }
  ctx.get = (name: string) => name === 'commandUi' ? ctx.commandUi : undefined
  return { ctx, registrations, locales, effects }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function asElement(value: unknown): UiElement {
  const record = asRecord(value)
  const props = asRecord(record?.props)
  if (!record || !props) throw new Error('Expected a rendered UI element')
  return { type: record.type, props }
}

function asComponent(value: unknown): UiComponent {
  if (typeof value !== 'function') throw new Error('Expected a UI component')
  return value as UiComponent
}

function childElement(element: UiElement, index: number): UiElement {
  const children = element.props.children
  if (!Array.isArray(children)) throw new Error('Expected rendered children')
  return asElement(children[index])
}

function stringItems(value: unknown): { id: string; label?: string }[] {
  if (!Array.isArray(value)) throw new Error('Expected a list of menu items')
  return value.map((item) => {
    const record = asRecord(item)
    if (typeof record?.id !== 'string') throw new Error('Expected menu item id')
    return {
      id: record.id,
      ...(typeof record.label === 'string' ? { label: record.label } : {}),
    }
  })
}

function invokeStringHandler(element: UiElement, name: string, value: string): void {
  const handler = element.props[name]
  if (typeof handler !== 'function') throw new Error(`Expected ${name} handler`)
  ;(handler as (value: string) => void)(value)
}

function invokeClickHandler(element: UiElement, name: string): void {
  const handler = element.props[name]
  if (typeof handler !== 'function') throw new Error(`Expected ${name} handler`)
  ;(handler as () => void)()
}

function findSave(node: unknown): UiElement | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findSave(child)
      if (found) return found
    }
    return undefined
  }
  const record = asRecord(node)
  if (!record) return undefined
  const element = asElement(record)
  const children = element.props.children
  if (Array.isArray(children) && children[0] === 'save' && typeof element.props.onClick === 'function') {
    return element
  }
  for (const value of Object.values(element.props)) {
    const found = findSave(value)
    if (found) return found
  }
  return undefined
}

describe('experts client bundle', () => {
  it('declares the required services and registers the sidebar entry and main page', () => {
    const bundle = loadBundle()
    expect(bundle.id).toBe('@deepseek-ai/hoshi-experts-client')
    expect(bundle.inject).toEqual(['slots', 'locale'])

    const { ctx, registrations, locales, effects } = clientContext()
    bundle.apply(ctx)
    for (const effect of effects) effect(ctx)

    expect(locales.hoshiExperts).toBeDefined()
    expect(registrations.map(item => item.name).sort()).toEqual([
      'conversation.input.left', 'main', 'sidebar.panellist',
    ])
    const panel = registrations.find(item => item.name === 'sidebar.panellist')!.options
    const main = registrations.find(item => item.name === 'main')!.options
    expect(panel.id).toBe('hoshi-experts')
    expect(main.key).toBe(panel.id)
    expect(typeof panel.label).toBe('function')
    expect(registrations.filter(item => item.name === 'sidebar.panellist')).toHaveLength(1)
    expect(registrations.filter(item => item.name === 'main')).toHaveLength(1)
    expect(effects.length).toBeGreaterThanOrEqual(2)
  })

  it('uses the official segmented tabs for the three sections and keeps experts as the first panel', () => {
    const bundle = loadBundle()
    const { ctx, effects, registrations } = clientContext()
    bundle.apply(ctx)
    for (const effect of effects) effect(ctx)

    const page = asComponent(registrations.find(item => item.name === 'main')!.component)
    const rendered = asElement(page({ t: (key: string) => key }))
    const tabs = childElement(rendered, 0)
    const panel = childElement(rendered, 1)

    expect(tabs.type).toBe(bundle.segmentedTabs)
    expect(tabs.props.items).toMatchObject([
      { value: 'experts', label: 'expertsTab', panelId: 'hoshi-assets-panel-experts' },
      { value: 'skills', label: 'skillsTab', panelId: 'hoshi-assets-panel-skills' },
      { value: 'connectors', label: 'connectorsTab', panelId: 'hoshi-assets-panel-connectors' },
      { value: 'plugins', label: 'pluginsTab', panelId: 'hoshi-assets-panel-plugins' },
    ])
    expect(panel.props).toMatchObject({
      id: 'hoshi-assets-panel-experts',
      role: 'tabpanel',
      'aria-labelledby': 'hoshi-assets-tab-experts',
    })
  })

  it('renders the selected skills section with user and Gateway market views', () => {
    const bundle = loadBundle(['skills'])
    const { ctx, effects, registrations } = clientContext()
    bundle.apply(ctx)
    for (const effect of effects) effect(ctx)

    const page = asComponent(registrations.find(item => item.name === 'main')!.component)
    const rendered = asElement(page({ t: (key: string) => key }))
    const tabs = childElement(rendered, 0)
    const panel = childElement(rendered, 1)

    expect(tabs.props.value).toBe('skills')
    expect(panel.props.id).toBe('hoshi-assets-panel-skills')
    const skillsSettings = childElement(panel, 0)
    if (typeof skillsSettings.type !== 'function') throw new Error('Expected the skills view component')
    const skillsView = asElement((skillsSettings.type as UiComponent)({ t: (key: string) => key }))
    expect(skillsView.props.className).toBe('hoshi-exp-section')
    expect(bundle.fetchMock).not.toHaveBeenCalled()
  })

  it('keeps experts out of the + menu and registers the composer control', () => {
    const bundle = loadBundle()
    const { ctx, effects } = clientContext()
    bundle.apply(ctx)
    for (const effect of effects) effect(ctx)
    expect(ctx.commandUi.register).not.toHaveBeenCalled()
  })

  it('loads experts after login without remounting the conversation', async () => {
    const bundle = loadBundle()
    const { ctx, registrations } = clientContext()
    bundle.apply(ctx)
    const control = asComponent(registrations.find(item => item.name === 'conversation.input.left')!.component)
    control({ sessionId: 'ses_1', t: (key: string) => key })
    bundle.fetchMock.mockResolvedValueOnce(Response.json({ loggedIn: false }))
      .mockResolvedValueOnce(Response.json({ loggedIn: true }))
      .mockResolvedValueOnce(Response.json({ experts: [{ id: 'exp_1' }] }))
      .mockResolvedValueOnce(Response.json({ expertId: 'exp_1' }))
    const cleanup = bundle.mount()
    await vi.waitFor(() => { expect(bundle.setters[4]).toHaveBeenCalledWith('sessionPending') })
    expect(bundle.fetchMock).toHaveBeenCalledOnce()
    expect(bundle.fetchMock.mock.calls[0][0]).toBe('/hoshi/session')
    bundle.events.dispatchEvent(new Event('hoshi:workspace-ready'))
    await vi.waitFor(() => { expect(bundle.setters[1]).toHaveBeenLastCalledWith('exp_1') })
    expect(bundle.setters[4]).toHaveBeenLastCalledWith('')
    expect(bundle.setters[0]).toHaveBeenLastCalledWith([{ id: 'exp_1' }])
    cleanup()
    bundle.events.dispatchEvent(new Event('hoshi:workspace-ready'))
    expect(bundle.fetchMock).toHaveBeenCalledTimes(4)
  })

  it('passes the selected expert id to the bind request', async () => {
    const bundle = loadBundle()
    const { ctx, effects, registrations } = clientContext()
    bundle.apply(ctx)
    for (const effect of effects) effect(ctx)

    const control = asComponent(registrations.find(item => item.name === 'conversation.input.left')!.component)
    bundle.fetchMock.mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({ expertId: 'exp_1' }),
    })
    const rendered = asElement(control({ sessionId: 'ses_1', locked: false, t: (key: string) => key }))
    const menu = childElement(rendered, 0)
    invokeStringHandler(menu, 'onSelect', 'exp_1')

    await vi.waitFor(() => { expect(bundle.fetchMock).toHaveBeenCalledOnce() })
    expect(JSON.parse(bundle.fetchMock.mock.calls[0][1].body)).toEqual({
      action: 'bind', sessionId: 'ses_1', expertId: 'exp_1',
    })
  })

  it('removes the empty choice and filters experts through the search field', () => {
    const experts = [
      { id: 'exp_doc', name: '文档顾问', description: '撰写文档', category: '办公文档', enabled: true },
      { id: 'exp_code', name: '代码顾问', description: '评审实现', category: '研发', enabled: true },
    ]
    const bundle = loadBundle([experts, null, true, false, '', '文档'])
    const { ctx, effects, registrations } = clientContext()
    bundle.apply(ctx)
    for (const effect of effects) effect(ctx)

    const control = asComponent(registrations.find(item => item.name === 'conversation.input.left')!.component)
    const rendered = asElement(control({ sessionId: 'ses_1', locked: false, t: (key: string) => key }))
    const menu = childElement(rendered, 0)
    const items = stringItems(menu.props.items)
    expect(items.map(item => item.id)).toEqual(['exp_doc'])
    expect(items.some(item => item.id === '')).toBe(false)
    expect(menu.props.search).toMatchObject({
      label: 'search',
      clearLabel: 'clearSearch',
      value: '文档',
      emptyMessage: 'noResults',
    })
  })

  it('offers an explicit footer action to unbind the selected expert', async () => {
    const bundle = loadBundle([[], 'exp_1', true, false, '', ''])
    const { ctx, effects, registrations } = clientContext()
    bundle.apply(ctx)
    for (const effect of effects) effect(ctx)
    bundle.fetchMock.mockResolvedValue({ status: 204, ok: true })

    const control = asComponent(registrations.find(item => item.name === 'conversation.input.left')!.component)
    const rendered = asElement(control({ sessionId: 'ses_1', locked: false, t: (key: string) => key }))
    const menu = childElement(rendered, 0)
    const footer = stringItems(menu.props.footer)
    expect(footer).toEqual([{ id: 'hoshi-clear-expert', label: 'clearSelection' }])
    invokeStringHandler(menu, 'onSelect', footer[0].id)

    await vi.waitFor(() => { expect(bundle.fetchMock).toHaveBeenCalledOnce() })
    expect(JSON.parse(bundle.fetchMock.mock.calls[0][1].body)).toEqual({
      action: 'unbind', sessionId: 'ses_1',
    })
  })

  it('sends the persona inside definition when creating an expert', async () => {
    const draft = {
      name: 'Research advisor',
      category: '产品',
      description: 'Helps clarify requirements',
      persona: 'You are a product advisor.',
      enabled: true,
    }
    const bundle = loadBundle(['experts', [], '', '全部', 'new', false, draft])
    const { ctx, effects, registrations } = clientContext()
    bundle.apply(ctx)
    for (const effect of effects) effect(ctx)
    bundle.fetchMock.mockResolvedValue({
      status: 201,
      ok: true,
      json: async () => ({ expert: { id: 'exp_new' } }),
    })

    const page = asComponent(registrations.find(item => item.name === 'main')!.component)
    const shell = asElement(page({ t: (key: string) => key }))
    const panel = childElement(shell, 1)
    const expertSettings = asComponent(childElement(panel, 0).type)
    const rendered = expertSettings({ t: (key: string) => key })
    const saveButton = findSave(rendered)
    if (!saveButton) throw new Error('Could not find save button')
    invokeClickHandler(saveButton, 'onClick')

    await vi.waitFor(() => { expect(bundle.fetchMock).toHaveBeenCalled() })
    expect(JSON.parse(bundle.fetchMock.mock.calls[0][1].body)).toEqual({
      action: 'create',
      input: {
        name: draft.name,
        category: draft.category,
        description: draft.description,
        definition: { persona: draft.persona },
        enabled: true,
      },
    })
  })
})
