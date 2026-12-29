/** Enterprise gateway sign-in gate: contract probe, wire validation, session and credential seams. */

import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { assertGateway, resolveGatewayUrl } from '../enterprise/gateway.js'
import { parseLoginRequest, parseLoginResponse, providerType } from '../enterprise/protocol.js'
import { cookieFingerprint, fingerprint, SessionGate, SESSION_KEY } from '../enterprise/session.js'
import { providerPlan } from '../enterprise/providers.js'

const TOKEN = 'A'.repeat(43)
const GATEWAY = 'http://127.0.0.1:8787'
const CONFIG = { gatewayUrl: GATEWAY, timeoutMs: 10_000, cookieName: 'hoshi_session' }

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function loginBody() {
  return {
    token: TOKEN,
    tokenType: 'Bearer',
    expiresAt: Date.now() + 3_600_000,
    user: { id: 'usr_1', username: 'alice', displayName: 'Alice', role: 'user', active: true },
    providers: [{
      id: 'prv_1', name: 'Company model', type: 'deepseek', baseUrl: 'https://models.example.test/v1',
      description: '', enabled: true, models: ['deepseek-chat', 'deepseek-reasoner'],
      keys: [{ id: 'key_1', label: 'default', apiKey: 'sk-company', enabled: true }],
    }],
    plugins: [],
  }
}

function gatewayClient(overrides: { product?: string; loginStatus?: number; meStatus?: number } = {}) {
  const body = loginBody()
  const request = vi.fn(async (url: string) => {
    if (url.endsWith('/api/v0/client/contract')) return response({ product: overrides.product ?? 'hoshi-gateway' })
    if (url.endsWith('/api/v0/client/login')) return overrides.loginStatus === undefined
      ? response(body) : response({ error: 'invalid_credentials' }, overrides.loginStatus)
    if (url.endsWith('/api/v0/client/me')) return overrides.meStatus === undefined
      ? response({ user: body.user, expiresAt: body.expiresAt }) : response({}, overrides.meStatus)
    if (url.endsWith('/api/v0/client/logout')) return response({ ok: true })
    throw new Error(`unexpected gateway request ${url}`)
  })
  return { request, body }
}

function host() {
  const records = new Map<string, { kind: string; payload?: unknown }>()
  const refs = new Map<string, string>()
  const settings = new Map<string, unknown>()
  const effects: (() => void)[] = []
  let selection = { provider: 'user-route', model: 'user-model' }
  const ctx = {
    logger: { warn: vi.fn() },
    credentials: {
      readRecord: async (key: string) => records.get(key),
      modifyRecord: async (key: string, mutate: (current: unknown) => Promise<{ kind: string; payload?: unknown }>) => {
        const next = await mutate(records.get(key))
        if (next !== undefined) records.set(key, next)
        return records.get(key)
      },
      deleteRecord: async (key: string) => { records.delete(key) },
      set: async (ref: string, value: string) => { refs.set(ref, value) },
      unset: async (ref: string) => { refs.delete(ref) },
    },
    settings: {
      mutate: async (_ns: string, ops: readonly { op: string; path: string[]; value?: unknown }[]) => {
        for (const op of ops) {
          if (op.op === 'set') settings.set(op.path.join('/'), op.value)
          else settings.delete(op.path.join('/'))
        }
      },
    },
    agentDefaultModel: {
      currentSelection: () => selection,
      saveSelection: async (next: { provider: string; model: string }) => { selection = next },
    },
    connection: {
      createPeer: () => {
        const controller = new AbortController()
        const peer = {
          signal: controller.signal,
          ctx: { effect: (execute: () => () => void) => { effects.push(execute()); return () => {} } },
          dispose: async () => { controller.abort() },
        }
        return peer
      },
    },
  }
  return { ctx, records, refs, settings, effects, selection: () => selection }
}

describe('gateway client contract', () => {
  it('accepts HTTPS and loopback HTTP origins only', () => {
    expect(resolveGatewayUrl('https://gateway.example.test')).toBe('https://gateway.example.test')
    expect(resolveGatewayUrl('http://127.0.0.1:8787/')).toBe('http://127.0.0.1:8787')
    expect(() => resolveGatewayUrl('http://gateway.example.test')).toThrow('requires HTTPS')
    expect(() => resolveGatewayUrl('https://user:pass@gateway.example.test')).toThrow('without credentials')
    expect(() => resolveGatewayUrl('https://gateway.example.test/path')).toThrow('without credentials')
  })

  it('rejects a backend that is not hoshi-gateway', async () => {
    const { request } = gatewayClient({ product: 'workdsh-admin' })
    await expect(assertGateway(GATEWAY, request, 5000)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    expect(request).toHaveBeenCalledExactlyOnceWith(`${GATEWAY}/api/v0/client/contract`, expect.anything())
  })

  it('validates request and login response shapes strictly', () => {
    expect(parseLoginRequest({ username: 'alice', password: 'secret' })).toEqual({ username: 'alice', password: 'secret' })
    expect(parseLoginRequest({ username: 'alice', password: 'secret', role: 'admin' })).toBeUndefined()
    expect(parseLoginRequest({ username: '', password: 'secret' })).toBeUndefined()
    expect(parseLoginRequest({ username: 'alice', password: 'a\u0000b' })).toBeUndefined()
    expect(parseLoginResponse({ ...loginBody(), tokenType: 'Basic' })).toBeUndefined()
    expect(parseLoginResponse({ ...loginBody(), user: { ...loginBody().user, active: false } })).toBeDefined()
    expect(parseLoginResponse(loginBody())?.providers[0]!.keys[0]!.apiKey).toBe('sk-company')
    const legacyLogin = parseLoginResponse({ ...loginBody(), plugins: [{
      id: 'plugin_1', name: 'example', version: '1.0.0', description: '', githubUrl: '', manifestUrl: 'https://example.com/plugin.json', checksum: '', enabled: true,
    }] })
    expect(legacyLogin?.pluginPolicy.required).toEqual([])
    expect(providerType('openai-compatible')).toBe('openai-compatible')
    expect(providerType('unknown')).toBe('custom')
  })

  it('maps each gateway provider to a custom route with its delivered models', () => {
    const plan = providerPlan(loginBody().providers)
    expect(plan).toHaveLength(1)
    expect(plan[0]!.route).toBe('hoshi-prv-1')
    expect(plan[0]!.ref).toBe('HOSHI_PRV_1_API_KEY')
    expect(plan[0]!.apiKey).toBe('sk-company')
    expect(plan[0]!.profile.api).toBe('openai-completions')
    expect(plan[0]!.profile.baseURL).toBe('https://models.example.test/v1')
    expect(plan[0]!.profile.models).toEqual([
      { id: 'deepseek-chat', name: 'deepseek-chat' },
      { id: 'deepseek-reasoner', name: 'deepseek-reasoner' },
    ])
  })

  it('keeps distinct routes for distinct providers and rejects a colliding id', () => {
    const providers = [loginBody().providers[0]!, { ...loginBody().providers[0]!, id: 'prv_2' }]
    expect(providerPlan(providers).map(item => item.route)).toEqual(['hoshi-prv-1', 'hoshi-prv-2'])
    const colliding = [loginBody().providers[0]!, { ...loginBody().providers[0]!, id: 'prv_1' }]
    expect(() => providerPlan(colliding)).toThrow('collide on route')
  })

  it('accepts legacy persisted providers without models and validates delivered ids', () => {
    const legacy = { ...loginBody().providers[0]! }
    delete (legacy as { models?: unknown }).models
    expect(parseLoginResponse({ ...loginBody(), providers: [legacy] })?.providers[0]!.models).toEqual([])
    expect(parseLoginResponse({ ...loginBody(), providers: [{ ...loginBody().providers[0]!, models: ['a', '', 3] }] })).toBeUndefined()
  })
})

describe('enterprise session gate', () => {
  it('keeps the token Host-only, publishes custom routes, and admits only the fingerprint cookie', async () => {
    const { ctx, records, refs, settings, selection } = host()
    const { request, body } = gatewayClient()
    const gate = new SessionGate({ ctx, config: CONFIG, request })
    const view = await gate.signIn('alice', 'secret')
    expect(view).toEqual({ loggedIn: true, user: { id: 'usr_1', username: 'alice', displayName: 'Alice' },
      expiresAt: body.expiresAt })
    expect(JSON.stringify(view)).not.toContain(TOKEN)
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      `${GATEWAY}/api/v0/client/contract`, `${GATEWAY}/api/v0/client/login`,
    ])
    const stored = records.get(SESSION_KEY)
    expect(stored?.kind).toBe('grant')
    expect((stored?.payload as { token: string }).token).toBe(TOKEN)
    expect(refs.get('HOSHI_PRV_1_API_KEY')).toBe('sk-company')
    expect(settings.get('providers/hoshi-prv-1')).toMatchObject({
      apiKeyEnv: 'HOSHI_PRV_1_API_KEY',
      api: 'openai-completions',
      baseURL: 'https://models.example.test/v1',
      models: [
        { id: 'deepseek-chat', name: 'deepseek-chat' },
        { id: 'deepseek-reasoner', name: 'deepseek-reasoner' },
      ],
    })
    expect(selection()).toEqual({ provider: 'hoshi-prv-1', model: 'deepseek-chat' })
    const digest = fingerprint(TOKEN)
    expect(digest).toBe(createHash('sha256').update(TOKEN).digest('hex'))
    expect(cookieFingerprint({ cookie: `other=1; hoshi_session=${digest}` }, 'hoshi_session')).toBe(digest)
    expect(cookieFingerprint({ cookie: `hoshi_session=${digest}; hoshi_session=${digest}` }, 'hoshi_session')).toBeUndefined()
    expect(gate.authenticate({ headers: { cookie: `hoshi_session=${digest}` } })).toBe(gate.peer)
    expect(gate.authenticate({ headers: { cookie: `hoshi_session=${'0'.repeat(64)}` } })).toBeUndefined()
    expect(gate.authenticate({ headers: {} })).toBeUndefined()
  })

  it('refuses invalid credentials without publishing a session', async () => {
    const { ctx, records, refs } = host()
    const { request } = gatewayClient({ loginStatus: 401 })
    const gate = new SessionGate({ ctx, config: CONFIG, request })
    await expect(gate.signIn('alice', 'wrong')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })
    expect(records.size).toBe(0)
    expect(refs.size).toBe(0)
    expect(gate.view()).toEqual({ loggedIn: false })
  })

  it('clears gateway routes on sign-out but preserves a user-added route and its default selection', async () => {
    const { ctx, records, refs, settings, selection } = host()
    const { request } = gatewayClient()
    const gate = new SessionGate({ ctx, config: CONFIG, request })
    await gate.signIn('alice', 'secret')
    settings.set('providers/user-route', { api: 'openai-completions', models: [{ id: 'user-model' }] })
    const confirmed = await gate.signOut()
    expect(confirmed).toBe(true)
    expect(request.mock.calls.some(([url]) => url.endsWith('/api/v0/client/logout'))).toBe(true)
    expect(records.size).toBe(0)
    expect(refs.size).toBe(0)
    expect(settings.has('providers/hoshi-prv-1')).toBe(false)
    expect(settings.has('providers/user-route')).toBe(true)
    expect(selection()).toEqual({ provider: 'user-route', model: 'user-model' })
    expect(gate.view()).toEqual({ loggedIn: false })
  })

  it('clears the local session when the gateway refuses the token', async () => {
    const { ctx, records } = host()
    const { request } = gatewayClient({ meStatus: 401 })
    const gate = new SessionGate({ ctx, config: CONFIG, request })
    await gate.signIn('alice', 'secret')
    gate.verifiedAt = 0
    expect(await gate.verify()).toBe(false)
    expect(records.size).toBe(0)
  })

  it('restores an unexpired persisted session and discards an expired one', async () => {
    const { ctx, records } = host()
    const { request, body } = gatewayClient()
    const payload = {
      version: 1, token: TOKEN, fingerprint: fingerprint(TOKEN), expiresAt: body.expiresAt,
      user: { id: 'usr_1', username: 'alice', displayName: 'Alice' }, providers: body.providers, plugins: [],
    }
    records.set(SESSION_KEY, { kind: 'grant', payload })
    const gate = new SessionGate({ ctx, config: CONFIG, request })
    await gate.restore()
    expect(gate.signedIn).toBe(true)
    expect(gate.authenticate({ headers: { cookie: `hoshi_session=${fingerprint(TOKEN)}` } })).toBe(gate.peer)
    records.set(SESSION_KEY, { kind: 'grant', payload: { ...payload, expiresAt: Date.now() - 1 } })
    const expired = new SessionGate({ ctx, config: CONFIG, request })
    await expired.restore()
    expect(expired.signedIn).toBe(false)
    expect(records.has(SESSION_KEY)).toBe(false)
  })
})
