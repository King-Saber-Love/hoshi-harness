/** HTTP client for the hoshi-gateway `/api/v0/client` protocol. */
import { HoshiGatewayError } from './errors.js'
import { parseLoginResponse, parseIdentityResponse, parseGatewayPlugin, parsePluginPolicy } from './protocol.js'

/** Hostnames allowed to serve enterprise credentials over plain HTTP. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Validate a deployment-owned gateway base URL.
 * @param value - configured base URL.
 * @returns origin without a trailing slash.
 * @throws {HoshiGatewayError} when the URL cannot host enterprise credentials safely.
 */
export function resolveGatewayUrl(value) {
  let url
  try {
    url = new URL(value)
  } catch (cause) {
    throw new HoshiGatewayError('Enterprise gateway URL is invalid', 'INVALID_CONFIG', { cause })
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
    throw new HoshiGatewayError('Enterprise gateway requires HTTPS outside loopback', 'INVALID_CONFIG')
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new HoshiGatewayError('Enterprise gateway URL must be an origin without credentials or a path', 'INVALID_CONFIG')
  }
  return url.origin
}

async function json(request, url, init, timeoutMs, failure) {
  let response
  try {
    response = await request(url, { redirect: 'error', ...init, signal: AbortSignal.timeout(timeoutMs) })
  } catch (cause) {
    throw new HoshiGatewayError(failure, 'GATEWAY_UNAVAILABLE', { cause })
  }
  let body
  try {
    body = await response.json()
  } catch (cause) {
    throw new HoshiGatewayError('Enterprise gateway returned an unusable response', 'INVALID_RESPONSE', { cause })
  }
  return { response, body }
}

/**
 * Probe the gateway before any credential leaves the Host.
 * @param gatewayUrl - validated gateway origin.
 * @param request - fetch implementation.
 * @param timeoutMs - per-request timeout.
 * @returns after the gateway identified itself as hoshi-gateway.
 * @throws {HoshiGatewayError} when the backend is not the supported gateway.
 */
export async function assertGateway(gatewayUrl, request, timeoutMs) {
  const { response, body } = await json(request, `${gatewayUrl}/api/v0/client/contract`, {},
    Math.min(timeoutMs, 5000), 'Enterprise gateway is unavailable')
  if (!response.ok || body === null || typeof body !== 'object' || body.product !== 'hoshi-gateway') {
    throw new HoshiGatewayError('Backend is not a supported enterprise gateway', 'INVALID_RESPONSE')
  }
}

/**
 * Exchange enterprise credentials for a bearer token and provider configuration.
 * @param gatewayUrl - validated gateway origin.
 * @param username - account name.
 * @param password - account password.
 * @param request - fetch implementation.
 * @param timeoutMs - per-request timeout.
 * @returns validated login response.
 */
export async function login(gatewayUrl, username, password, request, timeoutMs) {
  await assertGateway(gatewayUrl, request, timeoutMs)
  const { response, body } = await json(request, `${gatewayUrl}/api/v0/client/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  }, timeoutMs, 'Enterprise gateway is unavailable')
  if (response.status === 401) throw new HoshiGatewayError('Username or password is incorrect', 'INVALID_CREDENTIALS')
  if (!response.ok) throw new HoshiGatewayError(`Enterprise sign-in failed (${response.status})`, 'INVALID_RESPONSE')
  const parsed = parseLoginResponse(body)
  if (parsed === undefined) throw new HoshiGatewayError('Enterprise login response is invalid', 'INVALID_RESPONSE')
  return parsed
}

/**
 * Verify the token still names the same account.
 * @param gatewayUrl - validated gateway origin.
 * @param token - Host-only bearer token.
 * @param request - fetch implementation.
 * @param timeoutMs - per-request timeout.
 * @returns validated identity response.
 */
export async function identity(gatewayUrl, token, request, timeoutMs) {
  const { response, body } = await json(request, `${gatewayUrl}/api/v0/client/me`, {
    headers: { authorization: `Bearer ${token}` },
  }, timeoutMs, 'Enterprise identity check is unavailable')
  if (response.status === 401) throw new HoshiGatewayError('Enterprise session was revoked', 'NOT_SIGNED_IN')
  if (!response.ok) throw new HoshiGatewayError(`Enterprise identity check failed (${response.status})`, 'INVALID_RESPONSE')
  const parsed = parseIdentityResponse(body)
  if (parsed === undefined) throw new HoshiGatewayError('Enterprise identity response is invalid', 'INVALID_RESPONSE')
  return parsed
}

export async function plugins(gatewayUrl, token, request, timeoutMs) {
  const { response, body } = await json(request, `${gatewayUrl}/api/v0/client/plugins`, {
    headers: { authorization: `Bearer ${token}` },
  }, timeoutMs, 'Enterprise plugin catalog is unavailable')
  if (response.status === 401) throw new HoshiGatewayError('Enterprise session was revoked', 'NOT_SIGNED_IN')
  const items = Array.isArray(body?.plugins) ? body.plugins.map(parseGatewayPlugin) : undefined
  const policy = parsePluginPolicy(body?.pluginPolicy)
  if (!response.ok || items === undefined || items.some(item => item === undefined) || policy === undefined) {
    throw new HoshiGatewayError('Enterprise plugin catalog is invalid', 'INVALID_RESPONSE')
  }
  return { plugins: items, pluginPolicy: policy }
}

/**
 * Ask the gateway to revoke a bearer token.
 * @param gatewayUrl - validated gateway origin.
 * @param token - Host-only bearer token.
 * @param request - fetch implementation.
 * @param timeoutMs - per-request timeout.
 * @returns whether the gateway confirmed the revocation.
 */
export async function revoke(gatewayUrl, token, request, timeoutMs) {
  try {
    const response = await request(`${gatewayUrl}/api/v0/client/logout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
    return response.ok || response.status === 401
  } catch {
    return false
  }
}
