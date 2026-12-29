/** Strict wire and durable-state validation for the hoshi-gateway client protocol. */

/** Provider protocol families consumed by the Harness model router. */
export const PROVIDER_TYPES = ['deepseek', 'openai-compatible', 'anthropic', 'custom']

const TOKEN = /^[A-Za-z0-9_-]{32,256}$/u
const FINGERPRINT = /^[a-f0-9]{64}$/u

function record(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined
}

function text(value, max = 512) {
  return typeof value === 'string' && value.length <= max && !/[\u0000-\u001f]/u.test(value)
    ? value : undefined
}

function required(value, max = 512) {
  const found = text(value, max)
  return found !== undefined && found !== '' ? found : undefined
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function array(value) {
  return Array.isArray(value) ? value : undefined
}

/** @param value - unknown user fields. @returns public account facts or undefined. */
export function parsePublicUser(value) {
  const body = record(value)
  if (body === undefined) return undefined
  const id = required(body.id), username = required(body.username, 254), displayName = required(body.displayName)
  return id !== undefined && username !== undefined && displayName !== undefined
    ? { id, username, displayName } : undefined
}

/** @param value - unknown identity fields. @returns validated account facts or undefined. */
export function parseIdentityUser(value) {
  const body = record(value)
  const user = parsePublicUser(body)
  if (body === undefined || user === undefined) return undefined
  if (!['admin', 'user', 'owner'].includes(body.role) || typeof body.active !== 'boolean') return undefined
  return { ...user, role: body.role, active: body.active }
}

/** @param value - unknown key fields. @returns a validated key assignment or undefined. */
export function parseGatewayKey(value) {
  const body = record(value)
  if (body === undefined) return undefined
  const id = required(body.id), label = text(body.label), apiKey = required(body.apiKey, 8192)
  return id !== undefined && label !== undefined && apiKey !== undefined && typeof body.enabled === 'boolean'
    ? { id, label, apiKey, enabled: body.enabled } : undefined
}

/** @param value - unknown plugin fields. @returns a validated plugin descriptor or undefined. */
export function parseGatewayPlugin(value) {
  const body = record(value)
  if (body === undefined) return undefined
  const strings = ['name', 'version', 'description', 'githubUrl', 'manifestUrl', 'checksum']
    .map(field => [field, text(body[field], 2048)])
  const id = required(body.id)
  if (id === undefined || strings.some(([, field]) => field === undefined) || typeof body.enabled !== 'boolean'
    || (body.required !== undefined && typeof body.required !== 'boolean')) return undefined
  strings.unshift(['id', id])
  return { ...Object.fromEntries(strings), enabled: body.enabled, required: body.required === true }
}

/** Validate the enterprise-managed plugin market policy. */
export function parsePluginPolicy(value) {
  const body = record(value)
  if (body === undefined || !Number.isSafeInteger(body.revision) || body.revision < 0) return undefined
  const indexUrl = text(body.indexUrl, 2048)
  if (indexUrl !== '' && indexUrl !== undefined) {
    try {
      const parsed = new URL(indexUrl)
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) return undefined
    } catch { return undefined }
  }
  const required = array(body.required)?.map(parseGatewayPlugin)
  if (required === undefined || required.some(item => item === undefined)) return undefined
  return { revision: body.revision, indexUrl: indexUrl ?? '', required }
}

/**
 * Validate the model ids published for one provider.
 * @param value - unknown model ids.
 * @returns a list of distinct non-empty ids, or undefined when any entry is invalid.
 */
function parseModels(value) {
  const models = array(value)?.map(model => required(model, 256))
  if (models === undefined || models.some(model => model === undefined)) return undefined
  const seen = new Set()
  return models.filter((model) => {
    if (seen.has(model)) return false
    seen.add(model)
    return true
  })
}

/**
 * @param value - unknown provider fields.
 * @returns a validated provider with its model ids, or undefined. Persisted payloads from before models were
 *   delivered carry no `models` field and read as an empty list.
 */
export function parseGatewayProvider(value) {
  const body = record(value)
  if (body === undefined) return undefined
  const id = required(body.id), name = text(body.name), type = required(body.type, 64)
  const baseUrl = required(body.baseUrl, 2048), description = text(body.description, 2048)
  const keys = array(body.keys)?.map(parseGatewayKey)
  const rawModels = body.models === undefined ? [] : body.models
  const models = parseModels(rawModels)
  if ([id, name, type, baseUrl, description].includes(undefined) || keys === undefined || models === undefined
    || typeof body.enabled !== 'boolean' || keys.some(key => key === undefined)) return undefined
  return { id, name, type, baseUrl, description, enabled: body.enabled, keys, models }
}

/**
 * Validate the gateway login response; unknown fields never reach the session payload.
 * @param value - parsed JSON body.
 * @returns validated login response or undefined.
 */
export function parseLoginResponse(value) {
  const body = record(value)
  if (body === undefined) return undefined
  const token = required(body.token, 256), expiresAt = finite(body.expiresAt)
  const user = parseIdentityUser(body.user)
  const providers = array(body.providers)?.map(parseGatewayProvider)
  const plugins = array(body.plugins)?.map(parseGatewayPlugin)
  const pluginPolicy = body.pluginPolicy === undefined
    ? { revision: 0, indexUrl: '', required: [] }
    : parsePluginPolicy(body.pluginPolicy)
  if (token === undefined || !TOKEN.test(token) || body.tokenType !== 'Bearer' || expiresAt === undefined
    || user === undefined || providers === undefined || plugins === undefined || pluginPolicy === undefined
    || providers.some(item => item === undefined) || plugins.some(item => item === undefined)) return undefined
  return { token, tokenType: 'Bearer', expiresAt, user, providers, plugins, pluginPolicy }
}

/** @param value - parsed identity body. @returns validated identity response or undefined. */
export function parseIdentityResponse(value) {
  const body = record(value)
  const user = parseIdentityUser(body?.user)
  const expiresAt = finite(body?.expiresAt)
  return user !== undefined && expiresAt !== undefined ? { user, expiresAt } : undefined
}

/**
 * Validate the login request; reject extra fields and control characters.
 * @param value - parsed JSON body.
 * @returns validated credentials or undefined.
 */
export function parseLoginRequest(value) {
  const body = record(value)
  if (body === undefined || Object.keys(body).length !== 2) return undefined
  const username = required(body.username, 254), password = required(body.password, 512)
  return username !== undefined && password !== undefined ? { username, password } : undefined
}

/** @param value - unknown persisted payload. @returns validated session payload or undefined. */
export function parseSessionPayload(value) {
  const body = record(value)
  if (body === undefined || body.version !== 1) return undefined
  const token = required(body.token, 256), fingerprint = required(body.fingerprint, 64), expiresAt = finite(body.expiresAt)
  const user = parsePublicUser(body.user)
  const providers = array(body.providers)?.map(parseGatewayProvider)
  const plugins = array(body.plugins)?.map(parseGatewayPlugin)
  const pluginPolicy = body.pluginPolicy === undefined
    ? { revision: 0, indexUrl: '', required: [] }
    : parsePluginPolicy(body.pluginPolicy)
  if (token === undefined || !TOKEN.test(token) || fingerprint === undefined || !FINGERPRINT.test(fingerprint)
    || expiresAt === undefined || user === undefined || providers === undefined || plugins === undefined || pluginPolicy === undefined
    || providers.some(item => item === undefined) || plugins.some(item => item === undefined)) return undefined
  return { version: 1, token, fingerprint, expiresAt, user, providers, plugins, pluginPolicy }
}

/**
 * Map a gateway provider type to a closed Harness type.
 * @param value - gateway-provided type string.
 * @returns the known type, or `custom` for an unrecognized value.
 */
export function providerType(value) {
  return PROVIDER_TYPES.includes(value) ? value : 'custom'
}
