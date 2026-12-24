/** Host-side expert bridge: gateway client, session-persona binding, and local proxy. */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import { HoshiGatewayError } from './errors.js'

const PERSONA_SECTION = 'hoshi-expert-persona'
const PERSONA_ORDER = 0

/** Client for the hoshi-gateway `/api/v0/client/experts` CRUD protocol. */
export function createExpertClient({ gatewayUrl, tokenOf, request = fetch, timeoutMs = 10_000 }) {
  async function call(path, init = {}) {
    const token = tokenOf()
    if (!token) throw new HoshiGatewayError('Enterprise session is not signed in', 'NOT_SIGNED_IN')
    let response
    try {
      response = await request(`${gatewayUrl}${path}`, {
        redirect: 'error',
        ...init,
        headers: {
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
          authorization: `Bearer ${token}`,
          ...init.headers,
        },
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (cause) {
      throw new HoshiGatewayError('Expert gateway is unavailable', 'GATEWAY_UNAVAILABLE', { cause })
    }
    if (response.status === 401) throw new HoshiGatewayError('Enterprise session was revoked', 'NOT_SIGNED_IN')
    if (response.status === 204) return undefined
    let body
    try {
      body = await response.json()
    } catch (cause) {
      throw new HoshiGatewayError('Expert gateway returned an unusable response', 'INVALID_RESPONSE', { cause })
    }
    if (!response.ok) {
      throw new HoshiGatewayError(body?.message || `Expert request failed (${response.status})`, 'INVALID_RESPONSE')
    }
    return body
  }

  const base = '/api/v0/client/experts'
  return {
    list(filters = {}) {
      const query = new URLSearchParams()
      if (filters.origin) query.set('origin', filters.origin)
      if (filters.category) query.set('category', filters.category)
      const suffix = query.size > 0 ? `?${query}` : ''
      return call(`${base}${suffix}`).then(body => body.experts)
    },
    get(id) {
      return call(`${base}/${encodeURIComponent(id)}`).then(body => body.expert)
    },
    create(input) {
      return call(base, { method: 'POST', body: JSON.stringify(input) }).then(body => body.expert)
    },
    update(id, patch) {
      return call(`${base}/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) })
        .then(body => body.expert)
    },
    remove(id) {
      return call(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE' }).then(() => undefined)
    },
  }
}

/** Durable Hoshi-local mapping from a conversation session to its selected expert. */
export function createExpertBindingStore(filePath) {
  if (!isAbsolute(filePath)) throw new TypeError('Expert binding store path must be absolute')
  let writeTail = Promise.resolve()

  function load() {
    let text
    try {
      text = readFileSync(filePath, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return new Map()
      throw error
    }

    let document
    try {
      document = JSON.parse(text)
    } catch (cause) {
      throw new Error(`Expert binding store is invalid JSON: ${filePath}`, { cause })
    }
    if (document?.version !== 1 || !document.bindings || typeof document.bindings !== 'object'
      || Array.isArray(document.bindings)) {
      throw new Error(`Expert binding store has an unsupported format: ${filePath}`)
    }

    const bindings = new Map()
    for (const [sessionId, expertId] of Object.entries(document.bindings)) {
      if (!sessionId || typeof expertId !== 'string' || expertId.length === 0) {
        throw new Error(`Expert binding store contains an invalid entry: ${filePath}`)
      }
      bindings.set(sessionId, expertId)
    }
    return bindings
  }

  function save(bindings) {
    const contents = JSON.stringify({ version: 1, bindings: Object.fromEntries(bindings) })
    const operation = writeTail.catch(() => {}).then(async () => {
      await mkdir(dirname(filePath), { recursive: true })
      const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
      await writeFile(temporaryPath, contents, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      try {
        await rename(temporaryPath, filePath)
      } catch (error) {
        await rm(temporaryPath, { force: true })
        throw error
      }
    })
    writeTail = operation
    return operation
  }

  return { load, save }
}

/**
 * Bind a session to an expert persona via a systemPrompt section, never via agentPreset.
 * The section's text is a dynamic provider, so a later bind/unbind updates the live agent
 * without the agent-preset/locked restriction and without touching the official preset roster.
 */
export function createExpertBinder({ ctx, expertClient, bindingStore }) {
  const fibers = new Map()
  const sessionBindings = new Map(bindingStore.load())
  const agentSessions = new Map()
  let mutationTail = Promise.resolve()

  const expertOf = async (expertId) => {
    if (expertId === undefined) return undefined
    return expertClient.get(expertId)
  }

  const install = (agent, section) => {
    const existing = fibers.get(agent)
    if (existing !== undefined) existing.dispose().catch(() => {})
    const fiber = agent.ctx.inject(['systemPrompt'], scope => scope.systemPrompt.section(section))
    fibers.set(agent, fiber)
  }
  const remove = (agent) => {
    const fiber = fibers.get(agent)
    fibers.delete(agent)
    if (fiber !== undefined) fiber.dispose().catch(() => {})
  }

  const refresh = (sessionId) => {
    for (const [agent, id] of agentSessions) {
      if (id !== sessionId) continue
      const expertId = sessionBindings.get(sessionId)
      void expertOf(expertId).then((expert) => {
        if (agentSessions.get(agent) !== sessionId) return
        const persona = expert?.definition?.persona
        if (persona === undefined || persona === '') remove(agent)
        else install(agent, {
          name: PERSONA_SECTION,
          order: PERSONA_ORDER,
          text: persona,
          retirement: 'The expert persona no longer applies.',
        })
      }).catch((error) => { ctx.logger.warn('hoshi expert: bound expert could not be refreshed', error) })
    }
  }

  async function setBinding(sessionId, expertId) {
    const operation = mutationTail.catch(() => {}).then(async () => {
      const next = new Map(sessionBindings)
      if (expertId === undefined) next.delete(sessionId)
      else next.set(sessionId, expertId)
      await bindingStore.save(next)
      sessionBindings.clear()
      for (const [key, value] of next) sessionBindings.set(key, value)
    })
    mutationTail = operation
    await operation
  }

  function start() {
    ctx.on('agent/created', ({ agent }) => {
      const sessionId = agent.session.id
      agentSessions.set(agent, sessionId)
      const expertId = sessionBindings.get(sessionId)
      if (expertId === undefined) return
      void expertOf(expertId).then((expert) => {
        const persona = expert?.definition?.persona
        if (agentSessions.get(agent) !== sessionId || persona === undefined || persona === '') return
        install(agent, {
          name: PERSONA_SECTION,
          order: PERSONA_ORDER,
          text: persona,
          retirement: 'The expert persona no longer applies.',
        })
      }).catch((error) => { ctx.logger.warn('hoshi expert: bound expert could not be restored', error) })
    })
    ctx.on('agent/disposed', ({ agent }) => {
      agentSessions.delete(agent)
      remove(agent)
    })
  }

  async function bind(sessionId, expertId) {
    const expert = await expertClient.get(expertId)
    const persona = typeof expert?.definition?.persona === 'string' ? expert.definition.persona : undefined
    if (persona === undefined || persona === '') {
      throw new HoshiGatewayError('Expert has no persona', 'INVALID_RESPONSE')
    }
    await setBinding(sessionId, expertId)
    refresh(sessionId)
    return expertId
  }

  async function unbind(sessionId) {
    await setBinding(sessionId, undefined)
    refresh(sessionId)
  }

  async function release() {
    for (const agent of [...fibers.keys()]) remove(agent)
    agentSessions.clear()
    await mutationTail
  }

  return { start, bind, unbind, current: sessionId => sessionBindings.get(sessionId), release }
}

const ACTIONS = new Set(['list', 'get', 'create', 'update', 'delete', 'bind', 'unbind', 'current'])

/** Handle one local `/api/hoshi-experts` request from the renderer. */
export async function handleExpertRequest(expertClient, binder, request) {
  let body
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: 'invalid_request', message: 'Body must be a JSON object' }, { status: 400 })
  }
  if (!body || typeof body !== 'object' || !ACTIONS.has(body.action)) {
    return Response.json({ error: 'invalid_request', message: 'Unknown action' }, { status: 400 })
  }
  try {
    switch (body.action) {
      case 'list':
        return Response.json({ experts: await expertClient.list(body.filters ?? {}) })
      case 'get':
        return Response.json({ expert: await expertClient.get(String(body.id ?? '')) })
      case 'create':
        return Response.json({ expert: await expertClient.create(body.input ?? {}) }, { status: 201 })
      case 'update':
        return Response.json({ expert: await expertClient.update(String(body.id ?? ''), body.patch ?? {}) })
      case 'delete':
        await expertClient.remove(String(body.id ?? ''))
        return new Response(null, { status: 204 })
      case 'bind': {
        const expertId = await binder.bind(String(body.sessionId ?? ''), String(body.expertId ?? ''))
        return Response.json({ expertId })
      }
      case 'unbind':
        await binder.unbind(String(body.sessionId ?? ''))
        return new Response(null, { status: 204 })
      case 'current':
        return Response.json({ expertId: binder.current(String(body.sessionId ?? '')) ?? null })
    }
  } catch (error) {
    if (error instanceof HoshiGatewayError) {
      const status = error.code === 'NOT_SIGNED_IN' ? 401 : 502
      return Response.json({ error: error.code, message: error.message }, { status })
    }
    return Response.json({ error: 'internal_error', message: 'Expert operation failed' }, { status: 500 })
  }
}
