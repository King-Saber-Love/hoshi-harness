/** Enterprise connector catalog transport and profile bundle management through the Host plugin manager. */
import { HoshiGatewayError } from './errors.js'
import { createManagedBundlePolicy } from './managed-bundle-policy.js'

const POLICIES = new Set(['optional', 'required', 'blocked'])
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u

function failure(message, code = 'INVALID_RESPONSE') {
  return new HoshiGatewayError(message, code)
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateSlug(value) {
  if (typeof value !== 'string' || value.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value)) {
    throw failure('Gateway returned an invalid connector identifier')
  }
  return value
}

function marketConnector(value) {
  if (!object(value) || typeof value.name !== 'string' || typeof value.description !== 'string'
    || typeof value.category !== 'string' || typeof value.icon !== 'string'
    || typeof value.packageName !== 'string' || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(value.packageName)
    || typeof value.version !== 'string' || !VERSION_PATTERN.test(value.version)
    || typeof value.requiresAccount !== 'boolean' || !POLICIES.has(value.policy)
    || typeof value.enabled !== 'boolean') {
    throw failure('Gateway returned invalid connector metadata')
  }
  return {
    slug: validateSlug(value.slug),
    name: value.name,
    description: value.description,
    category: value.category,
    icon: value.icon,
    packageName: value.packageName,
    version: value.version,
    requiresAccount: value.requiresAccount,
    policy: value.policy,
    enabled: value.enabled,
  }
}

/** Authenticated client for the Gateway connector catalog API. */
export function createMarketConnectorClient({ gatewayUrl, tokenOf, request = fetch, timeoutMs = 10_000 }) {
  async function call(path) {
    const token = tokenOf()
    if (!token) throw failure('Enterprise session is not signed in', 'NOT_SIGNED_IN')
    let response
    try {
      response = await request(`${gatewayUrl}${path}`, {
        headers: { authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (cause) {
      throw new HoshiGatewayError('Connector gateway is unavailable', 'GATEWAY_UNAVAILABLE', { cause })
    }
    if (response.status === 401) throw failure('Enterprise session was revoked', 'NOT_SIGNED_IN')
    let body
    try {
      body = await response.json()
    } catch (cause) {
      throw new HoshiGatewayError('Connector gateway returned an unusable response', 'INVALID_RESPONSE', { cause })
    }
    if (!response.ok) {
      throw failure(body?.message || `Connector request failed (${response.status})`)
    }
    return body
  }

  return {
    async list() {
      const body = await call('/api/v0/client/connectors')
      if (!Array.isArray(body?.connectors)) throw failure('Gateway returned an invalid connector catalog')
      const connectors = body.connectors.map(marketConnector)
      if (new Set(connectors.map(connector => connector.slug)).size !== connectors.length) {
        throw failure('Gateway returned duplicate connector identifiers')
      }
      return connectors
    },
  }
}

/** Summary of one plugin-manager change. */
function changeSummary(result) {
  return {
    application: result?.application ?? 'failed',
    restartReason: result?.restartReason,
    enabled: result?.enabled,
    error: result?.error,
  }
}

/** Manage enterprise connector bundles in the profile through the Host plugin manager. */
export function createMarketConnectorManager({ ctx, client }) {
  let syncStatus
  const policy = createManagedBundlePolicy({ requiredCode: 'CONNECTOR_REQUIRED', blockedCode: 'CONNECTOR_BLOCKED' })

  const serialize = operation => policy.serialize(operation)

  function pluginManager() {
    const manager = typeof ctx.get === 'function' ? ctx.get('pluginManager') : ctx.pluginManager
    if (!manager) throw failure('Plugin management is unavailable in this profile', 'CONNECTOR_UNAVAILABLE')
    return manager
  }

  async function bundlesFor(connectors) {
    if (connectors.length === 0) return new Map()
    const manager = pluginManager()
    const names = [...new Set(connectors.map(connector => connector.packageName))]
    const bundles = await manager.listBundles({ names })
    return new Map(bundles.map(bundle => [bundle.name, bundle]))
  }

  function statusFor(connector, bundle) {
    if (connector.policy === 'blocked') return 'blocked'
    if (bundle?.installed !== true) return 'missing'
    return bundle.enabled ? 'enabled' : 'installed'
  }

  function installSpec(connector) {
    return `${connector.packageName}@${connector.version}`
  }

  async function loadCatalog() {
    const catalog = await client.list()
    let bundles = new Map()
    let pluginError
    try {
      bundles = await bundlesFor(catalog)
    } catch (error) {
      pluginError = error instanceof Error ? error.message : String(error)
    }
    return { catalog, bundles, pluginError }
  }

  async function view() {
    let catalog = []
    let bundles = new Map()
    let marketError
    let pluginError
    try {
      catalog = await client.list()
    } catch (error) {
      marketError = error instanceof Error ? error.message : String(error)
      ctx.logger.warn('hoshi connector: market catalog could not be loaded', error)
    }
    try {
      bundles = await bundlesFor(catalog)
    } catch (error) {
      pluginError = error instanceof Error ? error.message : String(error)
    }
    return {
      connectors: catalog.map(connector => {
        const bundle = bundles.get(connector.packageName)
        return {
          ...connector,
          status: statusFor(connector, bundle),
          installedVersion: bundle?.version ?? null,
          restartRequired: false,
        }
      }),
      syncStatus,
      marketError,
      pluginError,
    }
  }

  async function findConnector(slug) {
    const requested = validateSlug(slug)
    const catalog = await client.list()
    const connector = catalog.find(item => item.slug === requested)
    if (!connector) throw failure(`Connector "${requested}" is not available`, 'CONNECTOR_NOT_FOUND')
    return connector
  }

  async function install(slug) {
    const requested = validateSlug(slug)
    return serialize(async () => {
      const connector = await findConnector(requested)
      if (connector.policy === 'blocked') {
        throw failure(`Connector "${connector.slug}" is blocked by enterprise policy`, 'CONNECTOR_BLOCKED')
      }
      const manager = pluginManager()
      const before = await bundlesFor([connector])
      const existing = before.get(connector.packageName)
      if (existing?.installed === true && existing.enabled === true) {
        return { connector: { ...connector, status: statusFor(connector, existing), installedVersion: existing.version ?? null }, change: null }
      }
      let change = null
      if (existing?.installed !== true) {
        change = changeSummary(await manager.installBundle(installSpec(connector)))
      } else if (!existing.enabled) {
        change = changeSummary(await manager.setBundleEnabled(connector.packageName, true))
      }
      const after = await bundlesFor([connector])
      const bundle = after.get(connector.packageName)
      return {
        connector: {
          ...connector,
          status: statusFor(connector, bundle),
          installedVersion: bundle?.version ?? null,
        },
        change,
      }
    })
  }

  async function setEnabled(slug, enabled) {
    const requested = validateSlug(slug)
    return serialize(async () => {
      const connector = await findConnector(requested)
      policy.assertCanSetEnabled(connector, enabled)
      const manager = pluginManager()
      const change = changeSummary(await manager.setBundleEnabled(connector.packageName, enabled === true))
      const after = await bundlesFor([connector])
      const bundle = after.get(connector.packageName)
      return {
        connector: {
          ...connector,
          status: statusFor(connector, bundle),
          installedVersion: bundle?.version ?? null,
        },
        change,
      }
    })
  }

  async function uninstall(slug) {
    const requested = validateSlug(slug)
    return serialize(async () => {
      const connector = await findConnector(requested)
      policy.assertCanUninstall(connector)
      const manager = pluginManager()
      const before = await bundlesFor([connector])
      const existing = before.get(connector.packageName)
      let change = null
      if (existing?.installed === true) {
        change = changeSummary(await manager.removeBundle(connector.packageName))
      }
      const after = await bundlesFor([connector])
      const bundle = after.get(connector.packageName)
      return {
        connector: {
          ...connector,
          status: statusFor(connector, bundle),
          installedVersion: bundle?.version ?? null,
        },
        change,
      }
    })
  }

  async function reconcile() {
    return serialize(async () => {
      const results = { installed: [], disabled: [], current: [], errors: [] }
      try {
        const { catalog, bundles, pluginError } = await loadCatalog()
        if (pluginError) throw failure(pluginError, 'CONNECTOR_UNAVAILABLE')
        const manager = pluginManager()
        for (const connector of catalog) {
          const bundle = bundles.get(connector.packageName)
          try {
            if (connector.policy === 'required' && bundle?.installed !== true) {
              const change = await manager.installBundle(installSpec(connector))
              if (change?.application === 'failed') throw failure('Connector installation failed', 'CONNECTOR_INSTALL_FAILED')
              results.installed.push(connector.slug)
            } else if (connector.policy === 'required' && bundle?.enabled !== true) {
              const change = await manager.setBundleEnabled(connector.packageName, true)
              if (change?.application === 'failed') throw failure('Required connector could not be enabled', 'CONNECTOR_INSTALL_FAILED')
              results.installed.push(connector.slug)
            } else if (connector.policy === 'blocked' && bundle?.installed === true && bundle.enabled) {
              const change = await manager.setBundleEnabled(connector.packageName, false)
              if (change?.application === 'failed') throw failure('Connector could not be disabled', 'CONNECTOR_INSTALL_FAILED')
              results.disabled.push(connector.slug)
            } else {
              results.current.push(connector.slug)
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            results.errors.push({ slug: connector.slug, message })
            ctx.logger.warn(`hoshi connector: could not apply ${connector.slug}`, error)
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        results.errors.push({ message })
        ctx.logger.warn('hoshi connector: market sync failed', error)
      }
      syncStatus = { ...results, checkedAt: Date.now() }
      return syncStatus
    })
  }

  return { view, install, setEnabled, uninstall, reconcile }
}

const ACTIONS = new Set(['view', 'install', 'enable', 'disable', 'uninstall', 'sync'])

/** Handle one local `/api/hoshi-connectors` request from the renderer. */
export async function handleMarketConnectorRequest(manager, request) {
  let body
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: 'invalid_request', message: 'Body must be a JSON object' }, { status: 400 })
  }
  if (!object(body) || !ACTIONS.has(body.action)) {
    return Response.json({ error: 'invalid_request', message: 'Unknown action' }, { status: 400 })
  }
  try {
    switch (body.action) {
      case 'view':
        return Response.json(await manager.view())
      case 'install':
        return Response.json(await manager.install(body.slug))
      case 'enable':
        return Response.json(await manager.setEnabled(body.slug, true))
      case 'disable':
        return Response.json(await manager.setEnabled(body.slug, false))
      case 'uninstall':
        return Response.json(await manager.uninstall(body.slug))
      case 'sync':
        return Response.json({ syncStatus: await manager.reconcile() })
    }
  } catch (error) {
    if (error instanceof HoshiGatewayError) {
      const status = error.code === 'NOT_SIGNED_IN' ? 401
        : error.code === 'CONNECTOR_NOT_FOUND' ? 404
          : error.code.startsWith('CONNECTOR_') ? 409 : 502
      return Response.json({ error: error.code, message: error.message }, { status })
    }
    return Response.json({ error: 'internal_error', message: 'Connector operation failed' }, { status: 500 })
  }
}
