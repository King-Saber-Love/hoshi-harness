/** Host-only enterprise session state, credential record and Peer admission. */
import { createHash } from 'node:crypto'
import { identity, login, plugins, revoke } from './gateway.js'
import { parseSessionPayload } from './protocol.js'
import { providerPlan, registerPlan, withdrawPlan } from './providers.js'
import { HoshiGatewayError } from './errors.js'

/** Credential record owned by this plugin. */
export const SESSION_KEY = 'hoshi-gateway-account/session'

/** Interval between gateway identity checks while a session is in use. */
const VERIFY_INTERVAL_MS = 30_000
const MAX_GATEWAY_FAILURES = 2

/**
 * Derive the browser cookie fingerprint from the Host-only bearer token.
 * @param token - bearer token.
 * @returns lowercase hex SHA-256 digest.
 */
export function fingerprint(token) {
  return createHash('sha256').update(token).digest('hex')
}

/**
 * Build the persisted payload from a validated login response.
 * @param result - validated gateway login response.
 * @returns JSON-safe session payload.
 */
export function sessionPayload(result) {
  return {
    version: 1,
    token: result.token,
    fingerprint: fingerprint(result.token),
    expiresAt: result.expiresAt,
    user: { id: result.user.id, username: result.user.username, displayName: result.user.displayName },
    providers: result.providers,
    plugins: result.plugins,
    pluginPolicy: result.pluginPolicy,
  }
}

/**
 * Read one cookie value, refusing duplicates.
 * @param headers - incoming request headers.
 * @param name - enterprise session cookie name.
 * @returns the value, or undefined when absent, duplicated, or not a fingerprint.
 */
export function cookieFingerprint(headers, name) {
  const raw = headers instanceof Headers ? headers.get('cookie') : headers.cookie
  if (typeof raw !== 'string') return undefined
  let value
  for (const part of raw.split(';')) {
    const equals = part.indexOf('=')
    if (equals < 0 || part.slice(0, equals).trim() !== name) continue
    if (value !== undefined) return undefined
    value = part.slice(equals + 1).trim()
  }
  return value !== undefined && /^[a-f0-9]{64}$/u.test(value) ? value : undefined
}

/** One enterprise session shared by the Desktop Host's clients. */
export class SessionGate {
  /**
   * @param options - Host context, validated configuration, and injected HTTP client.
   */
  constructor({ ctx, config, request = fetch, onRelease }) {
    this.ctx = ctx
    this.config = config
    this.request = request
    this.onRelease = onRelease
    this.payload = undefined
    this.peer = undefined
    this.plan = undefined
    this.previousSelection = undefined
    this.verifiedAt = 0
    this.gatewayFailures = 0
  }

  /** @returns whether a live enterprise session is held. */
  get signedIn() {
    return this.payload !== undefined && this.payload.expiresAt > Date.now()
  }

  /** @returns safe session facts for the welcome backend and login page. */
  view() {
    return this.signedIn
      ? { loggedIn: true, user: this.payload.user, expiresAt: this.payload.expiresAt }
      : { loggedIn: false }
  }

  /**
   * Admit one request whose cookie fingerprint matches the live session.
   * @param request - connection trust request.
   * @returns the enterprise Peer, or undefined to try another provider.
   */
  authenticate(request) {
    if (this.peer === undefined || this.peer.signal.aborted || !this.signedIn) return undefined
    const value = cookieFingerprint(request.headers, this.config.cookieName)
    return value === this.payload.fingerprint ? this.peer : undefined
  }

  /** Restore a persisted session at Host boot. @returns after the state is adopted. */
  async restore() {
    const record = await this.ctx.credentials.readRecord(SESSION_KEY)
    if (record?.kind !== 'grant') return
    const payload = parseSessionPayload(record.payload)
    if (payload === undefined || payload.expiresAt <= Date.now()) {
      await this.ctx.credentials.deleteRecord(SESSION_KEY)
      return
    }
    await this.adopt(payload)
  }

  /**
   * Sign in through the gateway and publish the session's provider routes.
   * @param username - enterprise account name.
   * @param password - enterprise account password.
   * @returns safe session facts.
   */
  async signIn(username, password) {
    const result = await login(this.config.gatewayUrl, username, password, this.request, this.config.timeoutMs)
    const payload = sessionPayload(result)
    await this.ctx.credentials.modifyRecord(SESSION_KEY, async () => ({ kind: 'grant', payload }))
    await this.adopt(payload)
    return this.view()
  }

  /**
   * Recheck the token against the gateway, clearing the session on an explicit refusal.
   * @returns whether the session stays admitted.
   */
  async verify() {
    if (!this.signedIn) return false
    if (Date.now() - this.verifiedAt < VERIFY_INTERVAL_MS) return true
    this.verifiedAt = Date.now()
    try {
      const current = await identity(this.config.gatewayUrl, this.payload.token, this.request, this.config.timeoutMs)
      if (current.user.id !== this.payload.user.id) {
        await this.clear()
        return false
      }
      this.gatewayFailures = 0
      return true
    } catch (error) {
      if (error instanceof HoshiGatewayError && error.code === 'NOT_SIGNED_IN') {
        await this.clear()
        return false
      }
      if (error instanceof HoshiGatewayError && error.code === 'GATEWAY_UNAVAILABLE') {
        this.gatewayFailures += 1
        this.ctx.logger.warn(`hoshi gateway: identity check unavailable (${this.gatewayFailures}/${MAX_GATEWAY_FAILURES})`, error)
        if (this.gatewayFailures >= MAX_GATEWAY_FAILURES) {
          await this.clear()
          return false
        }
        return true
      }
      this.ctx.logger.warn('hoshi gateway: identity check failed', error)
      return true
    }
  }

  async refreshPlugins() {
    if (!this.signedIn) return false
    const current = await plugins(this.config.gatewayUrl, this.payload.token, this.request, this.config.timeoutMs)
    const same = JSON.stringify(this.payload.plugins) === JSON.stringify(current.plugins)
      && JSON.stringify(this.payload.pluginPolicy) === JSON.stringify(current.pluginPolicy)
    if (same) return true
    this.payload = { ...this.payload, plugins: current.plugins, pluginPolicy: current.pluginPolicy }
    await this.ctx.credentials.modifyRecord(SESSION_KEY, async () => ({ kind: 'grant', payload: this.payload }))
    return true
  }

  /**
   * Revoke the remote token and clear local state even when the gateway is unreachable.
   * @returns whether the gateway confirmed the revocation.
   */
  async signOut() {
    const token = this.payload?.token
    const confirmed = token === undefined
      ? true
      : await revoke(this.config.gatewayUrl, token, this.request, this.config.timeoutMs)
    await this.clear()
    return confirmed
  }

  async adopt(payload) {
    await this.release()
    this.payload = payload
    this.peer = this.ctx.connection.createPeer({ principal: { kind: 'owner' } })
    const peer = this.peer
    peer.ctx.effect(() => () => {
      if (this.peer === peer) this.peer = undefined
    }, 'hoshi-gateway-account: peer')
    this.previousSelection = this.ctx.agentDefaultModel.currentSelection()
    this.plan = providerPlan(payload.providers)
    await registerPlan(this.ctx, this.plan)
    const first = this.plan.find(item => item.models.length > 0)
    if (first !== undefined) {
      await this.ctx.agentDefaultModel.saveSelection({ provider: first.route, model: first.models[0] })
    }
    this.verifiedAt = Date.now()
  }

  async release() {
    if (this.plan !== undefined) {
      const current = this.ctx.agentDefaultModel.currentSelection()
      if (this.plan.some(item => item.route === current.provider)) {
        const previous = this.previousSelection
        // Restore only a selection that does not name one of the routes being withdrawn.
        if (previous !== undefined && !this.plan.some(item => item.route === previous.provider)) {
          await this.ctx.agentDefaultModel.saveSelection(previous)
        }
      }
      await withdrawPlan(this.ctx, this.plan)
    }
    this.plan = undefined
    this.previousSelection = undefined
    this.payload = undefined
    const peer = this.peer
    this.peer = undefined
    if (peer !== undefined) await peer.dispose()
    this.verifiedAt = 0
    this.gatewayFailures = 0
    if (this.onRelease !== undefined) await this.onRelease()
  }

  async clear() {
    await this.release()
    await this.ctx.credentials.deleteRecord(SESSION_KEY)
  }
}
