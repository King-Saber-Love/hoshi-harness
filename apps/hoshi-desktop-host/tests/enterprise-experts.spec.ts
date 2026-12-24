/** Host-side expert bridge: gateway client, session-persona binding, and local proxy. */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  createExpertClient,
  createExpertBinder,
  createExpertBindingStore,
  handleExpertRequest,
} from '../enterprise/experts.js'

const TOKEN = 'A'.repeat(43)
const GATEWAY = 'http://127.0.0.1:8787'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function expert(id: string, persona = 'You are a reviewer.') {
  return {
    id, ownerUserId: null, origin: 'system', category: '研发', name: 'Code Reviewer',
    description: '', definition: { persona },
    enabled: true, createdAt: 1000, updatedAt: 1000,
  }
}

function gateway() {
  return vi.fn(async (url: string, init?: RequestInit) => {
    expect(init?.headers).toMatchObject({ authorization: `Bearer ${TOKEN}` })
    if (url.includes('/experts?')) return json({ experts: [expert('exp_1')] })
    if (url.endsWith('/experts')) {
      if (init?.method === 'POST') return json({ expert: expert('exp_new') }, 201)
      return json({ experts: [expert('exp_1')] })
    }
    if (url.endsWith('/experts/exp_1')) {
      if (init?.method === 'PATCH') return json({ expert: expert('exp_1', 'Updated persona') })
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
      return json({ expert: expert('exp_1') })
    }
    return json({ expert: expert('exp_2') })
  })
}

function post(action: string, extra: Record<string, unknown> = {}): Request {
  return new Request('http://dsh.invalid/api/hoshi-experts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...extra }),
  })
}

function memoryBindingStore(initial = new Map()) {
  let bindings = new Map(initial)
  return {
    load: () => new Map(bindings),
    save: async (next) => { bindings = new Map(next) },
  }
}

/** Minimal agent + ctx harness for persona injection. */
function agentHarness() {
  type PromptSection = { name: string; order: number; text: string; retirement: string }
  type AgentScope = { systemPrompt: { getSectionOrder: () => number; section: (section: PromptSection) => () => void } }
  const sections: PromptSection[] = []
  const listeners = new Map<string, ((payload: unknown) => void)[]>()
  const agent = {
    session: { id: 'ses_1' },
    ctx: {
      inject: (_deps: string[], factory: (scope: AgentScope) => () => void) => {
        const disposer = factory({
          systemPrompt: {
            getSectionOrder: () => 0,
            section: (section: PromptSection) => {
              sections.push(section)
              return () => { const i = sections.indexOf(section); if (i >= 0) sections.splice(i, 1) }
            },
          },
        })
        return { dispose: async () => { disposer() } }
      },
    },
  }
  const ctx = {
    on: (name: string, fn: (payload: unknown) => void) => {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name)!.push(fn)
    },
    emit: (name: string, payload: unknown) => { for (const fn of listeners.get(name) ?? []) fn(payload) },
  }
  return { ctx, agent, sections }
}

describe('createExpertClient', () => {
  it('sends the Host-only bearer token and parses CRUD responses', async () => {
    const client = createExpertClient({ gatewayUrl: GATEWAY, tokenOf: () => TOKEN, request: gateway() })
    expect((await client.list()).map(item => item.id)).toEqual(['exp_1'])
    expect((await client.get('exp_1')).id).toBe('exp_1')
    expect((await client.create({ name: 'x' })).id).toBe('exp_new')
    expect((await client.update('exp_1', { name: 'y' })).updatedAt).toBe(1000)
    expect(await client.remove('exp_1')).toBeUndefined()
  })

  it('rejects when no session token is present', async () => {
    const client = createExpertClient({ gatewayUrl: GATEWAY, tokenOf: () => undefined, request: gateway() })
    await expect(client.list()).rejects.toMatchObject({ code: 'NOT_SIGNED_IN' })
  })
})

describe('createExpertBinder', () => {
  it('injects a persona section on agent/created and updates it on bind/unbind', async () => {
    const { ctx, agent, sections } = agentHarness()
    const expertClient = createExpertClient({ gatewayUrl: GATEWAY, tokenOf: () => TOKEN, request: gateway() })
    const binder = createExpertBinder({ ctx, expertClient, bindingStore: memoryBindingStore() })
    binder.start()

    // No binding at creation -> no section.
    ctx.emit('agent/created', { agent })
    await vi.waitFor(() => { expect(sections).toHaveLength(0) })

    // Bind -> persona injected via systemPrompt.section, not agentPreset.
    await binder.bind('ses_1', 'exp_1')
    await vi.waitFor(() => { expect(sections).toHaveLength(1) })
    expect(sections[0].name).toBe('hoshi-expert-persona')
    expect(sections[0].text).toBe('You are a reviewer.')
    expect(binder.current('ses_1')).toBe('exp_1')

    // Unbind -> section removed.
    await binder.unbind('ses_1')
    await vi.waitFor(() => { expect(sections).toHaveLength(0) })
    expect(binder.current('ses_1')).toBeUndefined()

    await binder.release()
  })

  it('restores the persona on agent/created when a binding already exists', async () => {
    const { ctx, agent, sections } = agentHarness()
    const expertClient = createExpertClient({ gatewayUrl: GATEWAY, tokenOf: () => TOKEN, request: gateway() })
    const binder = createExpertBinder({ ctx, expertClient, bindingStore: memoryBindingStore() })
    binder.start()
    await binder.bind('ses_1', 'exp_1')
    expect(binder.current('ses_1')).toBe('exp_1')
    expect(sections).toHaveLength(0)

    ctx.emit('agent/created', { agent })
    await vi.waitFor(() => { expect(sections).toHaveLength(1) })
    expect(sections[0].text).toBe('You are a reviewer.')
    await binder.release()
  })

  it('restores a binding from the durable store after binder recreation and persists unbind', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'hoshi-expert-bindings-'))
    try {
      const filePath = join(directory, 'expert-session-bindings.json')
      const expertClient = createExpertClient({ gatewayUrl: GATEWAY, tokenOf: () => TOKEN, request: gateway() })
      const firstHarness = agentHarness()
      const first = createExpertBinder({
        ctx: firstHarness.ctx,
        expertClient,
        bindingStore: createExpertBindingStore(filePath),
      })
      first.start()
      await first.bind('ses_1', 'exp_1')
      await first.release()

      const resumedHarness = agentHarness()
      const resumed = createExpertBinder({
        ctx: resumedHarness.ctx,
        expertClient,
        bindingStore: createExpertBindingStore(filePath),
      })
      expect(resumed.current('ses_1')).toBe('exp_1')
      resumed.start()
      resumedHarness.ctx.emit('agent/created', { agent: resumedHarness.agent })
      await vi.waitFor(() => { expect(resumedHarness.sections).toHaveLength(1) })

      await resumed.unbind('ses_1')
      expect(createExpertBindingStore(filePath).load().has('ses_1')).toBe(false)
      await resumed.release()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

})

describe('handleExpertRequest', () => {
  it('proxies CRUD and bind operations through the Host client', async () => {
    const { ctx } = agentHarness()
    const client = createExpertClient({ gatewayUrl: GATEWAY, tokenOf: () => TOKEN, request: gateway() })
    const binder = createExpertBinder({ ctx, expertClient: client, bindingStore: memoryBindingStore() })
    binder.start()

    const list = await handleExpertRequest(client, binder, post('list'))
    expect(list.status).toBe(200)
    expect((await list.json()).experts).toHaveLength(1)

    const bound = await handleExpertRequest(client, binder, post('bind', { sessionId: 'ses_1', expertId: 'exp_1' }))
    expect(bound.status).toBe(200)
    expect((await bound.json()).expertId).toBe('exp_1')

    const current = await handleExpertRequest(client, binder, post('current', { sessionId: 'ses_1' }))
    expect((await current.json()).expertId).toBe('exp_1')

    const unbound = await handleExpertRequest(client, binder, post('unbind', { sessionId: 'ses_1' }))
    expect(unbound.status).toBe(204)

    const bad = await handleExpertRequest(client, binder, post('unknown'))
    expect(bad.status).toBe(400)
    await binder.release()
  })
})
