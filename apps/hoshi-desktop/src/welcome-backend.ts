import type { ProductEvent } from '@deepseek-ai/dsh-client-product-analytics/types'
/** Native welcome operations against the enterprise gateway gate and the Host's shared settings. */

import { randomUUID } from 'node:crypto'
import type { WelcomeSignInResult } from './welcome-api.ts'

/** Metadata needed before the native entry or workspace becomes visible. */
export interface WelcomeState {
  /** Whether the Host holds a live enterprise gateway session. */
  readonly loggedIn: boolean
  readonly localePreference: string | null
  /** Effective Host theme preference; absent or invalid optional theme settings use system appearance. */
  readonly themePreference: 'light' | 'dark' | 'system'
}

/** Narrow operations available to the native welcome flow. */
export interface DesktopWelcomeBackend {
  /** @returns the current Host policy; every read observes live configuration. */
  analyticsEnabled(): Promise<boolean>
  /** @param event - desktop-owned fields. @returns after local Host intake. */
  report(event: ProductEvent): Promise<void>
  /** @returns Enterprise session state and the shared language and theme preferences. */
  read(): Promise<WelcomeState>
  /** @returns The saved UI language without account or provider requests. */
  readLocalePreference(): Promise<string | null>
  /**
   * Submit enterprise credentials to the Host's gateway gate.
   * @param username - enterprise account name.
   * @param password - enterprise account password.
   * @returns a safe outcome without provider diagnostics or credential values.
   */
  signIn(username: string, password: string): Promise<WelcomeSignInResult>
  /**
   * Revoke the enterprise session at the Host.
   * @returns whether the Host confirmed the revocation.
   */
  signOut(): Promise<boolean>
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Connect the native HTTP client to the Desktop Host; every request sends `cookie` explicitly and uses no cookie jar.
 * @param hostUrl - URL of the running Desktop Host; only its origin is used.
 * @param cookie - Desktop-private authentication header for this owned Host.
 * @param send - HTTP client for Host requests.
 * @returns enterprise sign-in and metadata reads over the Host's routes and standard RPC.
 */
export function connectDesktopWelcome(
  hostUrl: string,
  cookie: string,
  send: (input: string, init?: RequestInit) => Promise<Response> = fetch,
): DesktopWelcomeBackend {
  const origin = new URL(hostUrl).origin
  const invoke = async (
    request: { namespace: string; method: string; args: Record<string, unknown> },
    signal?: AbortSignal,
  ): Promise<unknown> => {
    const rpcId = randomUUID()
    const method = `${request.namespace}/${request.method}`
    const response = await send(new URL(`/api/${method}`, origin).href, {
      method: 'POST', redirect: 'error', ...(signal === undefined ? {} : { signal }),
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args: request.args } }),
    })
    if (!response.ok) throw new Error('desktop welcome: Web request failed')
    const envelope: unknown = await response.json()
    if (!record(envelope) || envelope.type !== 'server-response' || envelope.rpcId !== rpcId
      || !record(envelope.result) || envelope.result.ok !== true) {
      throw new Error('desktop welcome: Web RPC failed')
    }
    return envelope.result.value
  }
  const gatewayRequest = async (path: string, init: RequestInit = {}): Promise<{ ok: boolean; body: unknown }> => {
    const response = await send(new URL(path, origin).href, {
      redirect: 'error', ...init,
      headers: { ...init.headers, cookie },
      signal: AbortSignal.timeout(15_000),
    })
    const body: unknown = await response.json().catch(() => undefined)
    return { ok: response.ok, body }
  }
  const session = async (): Promise<boolean> => {
    const { ok, body } = await gatewayRequest('/hoshi/session')
    return ok && record(body) && body.loggedIn === true
  }
  const settings = async (): Promise<unknown[]> => {
    const value = await invoke({ namespace: 'settings', method: 'describe', args: {} })
    if (!record(value) || !Array.isArray(value.namespaces)) throw new Error('desktop welcome: missing settings namespaces')
    return value.namespaces
  }
  const localePreference = (namespaces: unknown[]): string | null => {
    const locale: unknown = namespaces.find((item: unknown) => record(item) && item.ns === 'locale')
    if (!record(locale) || !record(locale.value)
      || (locale.value.preference !== undefined && typeof locale.value.preference !== 'string')) {
      throw new Error('desktop welcome: invalid locale preference')
    }
    return locale.value.preference ?? null
  }
  const themePreference = (namespaces: unknown[]): WelcomeState['themePreference'] => {
    const theme = namespaces.find(item => record(item) && item.ns === 'ui-theme')
    if (theme === undefined) return 'system'
    const preference = record(theme) && record(theme.value) ? theme.value.preference : undefined
    if (preference === 'light' || preference === 'dark' || preference === 'system') return preference
    console.warn('desktop appearance: invalid Host theme preference; using system appearance')
    return 'system'
  }
  return {
    async read() {
      const [loggedIn, namespaces] = await Promise.all([session(), settings()])
      return { loggedIn, localePreference: localePreference(namespaces), themePreference: themePreference(namespaces) }
    },
    async analyticsEnabled() {
      const enabled = await invoke({ namespace: 'productAnalytics', method: 'enabled', args: {} }, AbortSignal.timeout(1000))
      if (typeof enabled !== 'boolean') throw new Error('desktop analytics: invalid collection policy')
      return enabled
    },
    async report(event) { await invoke({ namespace: 'productAnalytics', method: 'report', args: { event } }, AbortSignal.timeout(1000)) },
    async readLocalePreference() {
      return localePreference(await settings())
    },
    async signIn(username, password) {
      try {
        const { ok, body } = await gatewayRequest('/hoshi/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username, password }),
        })
        if (ok && record(body) && body.ok === true) return { ok: true }
        const message = record(body) && typeof body.message === 'string' && body.message.length <= 256
          ? body.message : 'Sign-in failed. Please try again.'
        return { ok: false, message }
      } catch {
        return { ok: false, message: 'Enterprise gateway is unavailable. Please try again.' }
      }
    },
    async signOut() {
      const { ok, body } = await gatewayRequest('/hoshi/logout', { method: 'POST' })
      return ok && record(body) && body.ok === true
    },
  }
}
