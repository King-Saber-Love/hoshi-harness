/** Hoshi Session client bundle: delete menu and native confirmation overlay. */

import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'

interface ModuleDefinition {
  id: string
  factory: (require: (name: string) => unknown) => {
    inject: string[]
    apply: (ctx: Record<string, unknown>) => void
  }
}

it('registers a session delete context-menu contribution and confirmation overlay', () => {
  const source = readFileSync(new URL('../session-client/client.js', import.meta.url), 'utf8')
  let loaded: ModuleDefinition | undefined
  const window = { __ModuleLoader__: { load: (value: ModuleDefinition) => { loaded = value } } }
  const primitives = {
    Button: () => null,
    Modal: () => null,
    IconTrashOutlineRegular: () => null,
  }
  runInNewContext(source, { window, console, fetch: vi.fn() })
  const module = loaded!.factory((name: string) => {
    if (name === 'react') return {
      createElement: vi.fn(() => null),
      useEffect: vi.fn(),
      useState: vi.fn((value: unknown) => [value, vi.fn()]),
    }
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return primitives
    throw new Error(`unexpected require ${name}`)
  })
  const registrations: { name: string; options: Record<string, unknown> }[] = []
  const menu = { register: vi.fn(() => () => {}) }
  const ctx = {
    locale: { register: vi.fn(), bind: vi.fn(() => (key: string) => key) },
    contextMenus: menu,
    slots: {
      inject: vi.fn((_name: string, factory: () => unknown) => { factory() }),
      register: vi.fn((options: Record<string, unknown>) => {
        registrations.push({ name: String(options.name), options })
        return () => {}
      }),
    },
    effect: vi.fn((effect: () => unknown) => { effect() }),
  }

  module.apply(ctx)
  expect(module.inject).toEqual(['contextMenus', 'locale', 'slots', 'sessions', 'uiSession', 'uiWorkspace'])
  expect(menu.register).toHaveBeenCalledWith(expect.objectContaining({
    id: 'hoshi-session-delete', target: 'session', order: 650,
  }))
  expect(registrations.map(item => item.name).sort()).toEqual(['contextMenu.icon', 'shell.overlay'])
})

it('opens a fresh session after a successful deletion', async () => {
  const source = readFileSync(new URL('../session-client/client.js', import.meta.url), 'utf8')
  let loaded: ModuleDefinition | undefined
  const window = { __ModuleLoader__: { load: (value: ModuleDefinition) => { loaded = value } } }
  const fetch = vi.fn(async () => new Response(JSON.stringify({ deleted: true }), { status: 200 }))
  const sessions = { refresh: vi.fn(async () => {}) }
  const uiWorkspace = { startSession: vi.fn() }
  let currentSession = 'session-1'
  const uiSession = { adapter: { current: { getSnapshot: () => ({ key: currentSession }) } } }
  const modal = vi.fn()
  const button = vi.fn()
  runInNewContext(source, { window, console, fetch, Response })
  const module = loaded!.factory((name: string) => {
    if (name === 'react') return {
      createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({
        type, props: { ...props, children },
      }),
      useEffect: vi.fn(),
      useState: vi.fn((value: unknown) => [value, vi.fn()]),
    }
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client') {
      return { Button: button, Modal: modal, IconTrashOutlineRegular: () => null }
    }
    throw new Error(`unexpected require ${name}`)
  })
  let menuDefinition: { resolve: (input: Record<string, unknown>) => unknown[] } | undefined
  const registrations: { name: string; options: Record<string, unknown> }[] = []
  const ctx = {
    locale: { register: vi.fn(), bind: vi.fn(() => (key: string) => key) },
    contextMenus: { register: vi.fn((value: typeof menuDefinition) => { menuDefinition = value; return () => {} }) },
    sessions,
    uiSession,
    uiWorkspace,
    slots: {
      inject: vi.fn((_name: string, factory: () => unknown) => { factory() }),
      register: vi.fn((options: Record<string, unknown>, component: unknown) => {
        registrations.push({ name: String(options.name), options: { ...options, component } })
        return () => {}
      }),
    },
    effect: vi.fn((effect: () => unknown) => { effect() }),
  }

  module.apply(ctx)
  const menu = menuDefinition!.resolve({ sessionId: 'session-1', displayTitle: '问候' }) as { run: () => void }[]
  menu[0]!.run()
  const overlay = registrations.find(item => item.name === 'shell.overlay')!.options.component as (props: Record<string, unknown>) => {
    props: { footer: { props: { children: { props: { onClick: () => void } }[] } } }
  }
  const element = overlay({ t: (key: string) => key })
  const rendered = element.type(element.props)
  const confirm = rendered.props.footer.props.children[1]!.props.onClick
  confirm()
  await vi.waitFor(() => { expect(fetch).toHaveBeenCalledOnce() })
  await vi.waitFor(() => { expect(uiWorkspace.startSession).toHaveBeenCalledOnce() })
  expect(sessions.refresh).toHaveBeenCalledOnce()

  currentSession = 'session-1'
  menuDefinition!.resolve({ sessionId: 'session-2', displayTitle: '其他会话' })[0]!.run()
  const otherElement = overlay({ t: (key: string) => key })
  const otherRendered = otherElement.type(otherElement.props)
  otherRendered.props.footer.props.children[1]!.props.onClick()
  await vi.waitFor(() => { expect(fetch).toHaveBeenCalledTimes(2) })
  expect(sessions.refresh).toHaveBeenCalledOnce()
  expect(uiWorkspace.startSession).toHaveBeenCalledOnce()
})
