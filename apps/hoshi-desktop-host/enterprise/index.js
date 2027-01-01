/** Single enterprise gateway sign-in gate for the Desktop Host. */
import { join } from 'node:path'
import { resolveGatewayUrl } from './gateway.js'
import { parseLoginRequest } from './protocol.js'
import { loginPage } from './login-page.js'
import { HoshiGatewayError } from './errors.js'
import { SessionGate } from './session.js'
import {
  createExpertClient, createExpertBinder, createExpertBindingStore,
  handleExpertRequest,
} from './experts.js'
import {
  createMarketSkillClient, createMarketSkillManager, handleMarketSkillRequest,
} from './skills.js'
import { createGatewayPluginManager } from './plugins.js'
import { deleteHoshiSession, HoshiSessionDeleteError, installSessionHandleTracker } from './session-delete.js'

/** Stable plugin name used by the profile patch row. */
export const name = 'hoshi-gateway-account'

/** Services whose declarations must exist before the gate registers its routes. */
export const inject = [
  'webServer', 'connection', 'connection.authentication', 'credentials', 'settings', 'agentDefaultModel',
  'skills', 'agents', 'sessions', 'sessionPersistence', 'workspaceRegistry',
]

/**
 * Validate the configuration supplied by the profile patch row.
 * @param value - interpolated plugin config.
 * @returns normalized deployment settings.
 * @throws {HoshiGatewayError} when a setting cannot support the gate.
 */
export function resolveSettings(value) {
  const body = typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
  const gatewayUrl = resolveGatewayUrl(typeof body.gatewayUrl === 'string'
    ? body.gatewayUrl : 'http://127.0.0.1:8787')
  const timeoutMs = typeof body.timeoutMs === 'number' && Number.isFinite(body.timeoutMs) && body.timeoutMs > 0
    ? body.timeoutMs : 10000
  const cookieName = typeof body.cookieName === 'string' && /^[A-Za-z][A-Za-z0-9_-]*$/u.test(body.cookieName)
    ? body.cookieName : 'hoshi_session'
  return { gatewayUrl, timeoutMs, cookieName }
}

/** Maximum accepted JSON body for the login route. */
const MAX_BODY_BYTES = 1024
/** Gateway paths owned by the gate. */
const LOGIN_PATH = '/hoshi/login'
const SESSION_PATH = '/hoshi/session'
const LOGOUT_PATH = '/hoshi/logout'
const SESSION_DELETE_PATH = '/api/hoshi-sessions'

async function readJson(request) {
  if (!String(request.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) return undefined
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) return undefined
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  })
  response.end(JSON.stringify(body))
}

function failureStatus(error) {
  if (!(error instanceof HoshiGatewayError)) return 500
  if (error.code === 'INVALID_CREDENTIALS') return 401
  if (error.code === 'GATEWAY_UNAVAILABLE') return 502
  if (error.code === 'INVALID_RESPONSE') return 502
  return 500
}

/**
 * Install the gateway gate, its HTTP routes and the fingerprint authentication provider.
 * @param ctx - plugin context created by the profile patch row.
 * @param config - validated deployment settings.
 */
export function apply(ctx, config) {
  const settings = resolveSettings(config)
  const sessionHandles = installSessionHandleTracker(ctx)
  const expertClient = createExpertClient({
    gatewayUrl: settings.gatewayUrl,
    tokenOf: () => gate.payload?.token,
    request: fetch,
    timeoutMs: settings.timeoutMs,
  })
  const dataHome = process.env.DSH_HOME?.trim()
  if (!dataHome) throw new Error('hoshi gateway: DSH_HOME is required for persistent expert bindings')
  const bindingStore = createExpertBindingStore(join(dataHome, 'expert-session-bindings.json'))
  const binder = createExpertBinder({ ctx, expertClient, bindingStore })
  binder.start()
  const marketSkillClient = createMarketSkillClient({
    gatewayUrl: settings.gatewayUrl,
    tokenOf: () => gate.payload?.token,
    request: fetch,
    timeoutMs: settings.timeoutMs,
  })
  const marketSkills = createMarketSkillManager({ ctx, client: marketSkillClient, dshHome: dataHome })
  let syncingSkills = false
  const syncSkillsInBackground = () => {
    if (syncingSkills) return
    syncingSkills = true
    void marketSkills.reconcile()
      .catch(error => { ctx.logger.warn('hoshi skill: background sync failed', error) })
      .finally(() => { syncingSkills = false })
  }
  const SKILL_SYNC_INTERVAL_MS = 30 * 60 * 1000
  const syncBackgroundServices = () => {
    syncSkillsInBackground()
    void gatewayPlugins.reconcile().catch(error => { ctx.logger.warn('hoshi plugin: background sync failed', error) })
  }
  const gate = new SessionGate({ ctx, config: settings, onRelease: () => binder.release() })
  const gatewayPlugins = createGatewayPluginManager({ ctx, gate })
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/hoshi-experts',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => handleExpertRequest(expertClient, binder, request),
  }), 'hoshi-gateway-account: experts')
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/hoshi-skills',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => handleMarketSkillRequest(marketSkills, request),
  }), 'hoshi-gateway-account: skills')
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/hoshi-plugins',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      let body
      try { body = await request.json() } catch { return Response.json({ error: 'invalid_request', message: 'Body must be JSON' }, { status: 400 }) }
      try {
        await gate.refreshPlugins()
        if (body?.action === 'view') return Response.json(await gatewayPlugins.view())
        if (body?.action === 'install' && typeof body.name === 'string') return Response.json({ change: await gatewayPlugins.install(body.name) })
        if (body?.action === 'uninstall' && typeof body.name === 'string') return Response.json({ change: await gatewayPlugins.uninstall(body.name) })
        return Response.json({ error: 'invalid_request', message: 'Unknown plugin action' }, { status: 400 })
      } catch (error) {
        const code = error?.code ?? 'PLUGIN_OPERATION_FAILED'
        const status = code === 'PLUGIN_NOT_FOUND' ? 404 : code === 'PLUGIN_REQUIRED' ? 409 : 502
        return Response.json({ error: code, message: error instanceof Error ? error.message : String(error) }, { status })
      }
    },
  }), 'hoshi-gateway-account: plugins')
  ctx.effect(() => ctx.connection.fetch.register({
    path: SESSION_DELETE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      if (!gate.signedIn) return Response.json({ error: 'NOT_SIGNED_IN', message: 'Sign in is required.' }, { status: 401 })
      let body
      try { body = await request.json() } catch { return Response.json({ error: 'INVALID_REQUEST', message: 'Body must be JSON.' }, { status: 400 }) }
      if (body?.action !== 'delete' || typeof body.sessionId !== 'string') {
        return Response.json({ error: 'INVALID_REQUEST', message: 'A Session ID is required.' }, { status: 400 })
      }
      try {
        const result = await deleteHoshiSession(ctx, body.sessionId, { handleOf: sessionHandles.get })
        return Response.json(result)
      } catch (error) {
        const code = error instanceof HoshiSessionDeleteError ? error.code : 'SESSION_DELETE_FAILED'
        const status = code === 'SESSION_NOT_FOUND' ? 404
          : code === 'INVALID_SESSION_ID' || code === 'INVALID_REQUEST' ? 400
            : code === 'SESSION_DELETE_UNSUPPORTED' ? 409
              : 500
        return Response.json({ error: code, message: error instanceof Error ? error.message : String(error) }, { status })
      }
    },
  }), 'hoshi-gateway-account: session deletion')
  ctx.effect(() => {
    void gate.restore().then(() => {
      if (gate.signedIn) syncBackgroundServices()
    }).catch(error => { ctx.logger.warn('hoshi gateway: session restore failed', error) })
    const timer = setInterval(() => {
      if (gate.signedIn) syncBackgroundServices()
    }, SKILL_SYNC_INTERVAL_MS)
    timer.unref?.()
    return () => {
      clearInterval(timer)
      void gate.release()
    }
  }, 'hoshi-gateway-account: session')
  ctx['connection.authentication'].register({ authenticate: request => gate.authenticate(request) })

  ctx.inject(['webServer'], (webCtx) => {
    const secure = webCtx.webServer.protocol === 'https:'
    const cookie = (value, age) => `${settings.cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${String(age)}${secure ? '; Secure' : ''}`

    webCtx.on('webserver/request', async (request, response, next) => {
      const url = new URL(request.url ?? '/', 'http://dsh.invalid')
      if (url.pathname === '/' && !gate.signedIn) {
        response.writeHead(302, { location: LOGIN_PATH, 'cache-control': 'no-store' }).end()
        return
      }
      await next()
    })

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: LOGIN_PATH,
      auth: request => request.method === 'POST' ? 'required' : 'anonymous',
      async handler(request, response) {
        if (request.method === 'GET' || request.method === 'HEAD') {
          const html = loginPage('Hoshi Harness')
          response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
            'x-content-type-options': 'nosniff' })
          response.end(request.method === 'HEAD' ? undefined : html)
          return
        }
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'GET, HEAD, POST' }).end()
          return
        }
        const body = await readJson(request)
        const credentials = parseLoginRequest(body)
        if (credentials === undefined) {
          sendJson(response, 400, { ok: false, message: 'Enter a username and password.' })
          return
        }
        try {
          const view = await gate.signIn(credentials.username, credentials.password)
          syncBackgroundServices()
          sendJson(response, 200, { ok: true, ...view }, {
            'set-cookie': cookie(gate.payload.fingerprint, Math.max(0, Math.floor((view.expiresAt - Date.now()) / 1000))),
          })
        } catch (error) {
          sendJson(response, failureStatus(error), {
            ok: false,
            message: error instanceof HoshiGatewayError ? error.message : 'Sign-in failed. Please try again.',
          })
        }
      },
    }), 'hoshi-gateway-account: login')

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: SESSION_PATH,
      auth: 'required',
      async handler(request, response) {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET, HEAD' }).end()
          return
        }
        await gate.verify()
        const body = gate.view()
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        response.end(request.method === 'HEAD' ? undefined : JSON.stringify(body))
      },
    }), 'hoshi-gateway-account: session route')

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: LOGOUT_PATH,
      auth: 'required',
      async handler(request, response) {
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' }).end()
          return
        }
        const confirmed = await gate.signOut()
        sendJson(response, 200, { ok: true, confirmed }, { 'set-cookie': cookie('', 0) })
      },
    }), 'hoshi-gateway-account: logout')
  })
}
