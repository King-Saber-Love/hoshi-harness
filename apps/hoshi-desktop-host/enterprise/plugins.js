/** Background reconciliation for gateway-owned DSH bundles. */
import { HoshiGatewayError } from './errors.js'
import { createManagedBundlePolicy } from './managed-bundle-policy.js'

function failure(message, code = 'PLUGIN_SYNC_FAILED') {
  return new HoshiGatewayError(message, code)
}

function pluginManager(ctx) {
  const manager = typeof ctx.get === 'function' ? ctx.get('pluginManager') : ctx.pluginManager
  if (!manager) throw failure('Plugin management is unavailable in this profile', 'PLUGIN_MANAGER_UNAVAILABLE')
  return manager
}

function requiredPlugins(gate) {
  const plugins = gate.payload?.pluginPolicy?.required ?? gate.payload?.plugins
  if (!Array.isArray(plugins)) return []
  return plugins.filter(plugin => plugin.enabled === true)
}

function catalogPlugins(gate) {
  const plugins = gate.payload?.plugins
  return Array.isArray(plugins) ? plugins.filter(plugin => plugin.enabled === true) : []
}

function installSpec(plugin) {
  if (typeof plugin.name !== 'string' || !plugin.name || typeof plugin.version !== 'string' || !plugin.version) {
    throw failure('Gateway returned an invalid plugin spec', 'PLUGIN_INVALID_SPEC')
  }
  if (typeof plugin.manifestUrl === 'string' && /^https:\/\/.+\.tgz(?:$|\?)/u.test(plugin.manifestUrl)) {
    return plugin.manifestUrl
  }
  return `${plugin.name}@${plugin.version}`
}

function summarize(result) {
  return {
    application: result?.application ?? 'failed',
    restartReason: result?.restartReason,
    enabled: result?.enabled,
    error: result?.error,
  }
}

/**
 * Reconcile the plugins delivered by the authenticated gateway session.
 * The operation is intentionally serialized and is called in the background after login.
 */
export function createGatewayPluginManager({ ctx, gate }) {
  let syncStatus
  let guarded = false
  const policy = createManagedBundlePolicy({ requiredCode: 'PLUGIN_REQUIRED', blockedCode: 'PLUGIN_BLOCKED' })

  const serialize = operation => policy.serialize(operation)

  function installGuards() {
    if (guarded) return
    const manager = pluginManager(ctx)
    const removeBundle = manager.removeBundle?.bind(manager)
    const setBundleEnabled = manager.setBundleEnabled?.bind(manager)
    if (removeBundle !== undefined) {
      manager.removeBundle = async (name, ...args) => {
        if (requiredPlugins(gate).some(plugin => plugin.name === name)) {
          throw failure(`Plugin ${name} is required by enterprise policy`, 'PLUGIN_REQUIRED')
        }
        return removeBundle(name, ...args)
      }
    }
    if (setBundleEnabled !== undefined) {
      manager.setBundleEnabled = async (name, enabled, ...args) => {
        if (enabled === false && requiredPlugins(gate).some(plugin => plugin.name === name)) {
          throw failure(`Plugin ${name} is required by enterprise policy`, 'PLUGIN_REQUIRED')
        }
        return setBundleEnabled(name, enabled, ...args)
      }
    }
    const market = typeof ctx.get === 'function' ? ctx.get('pluginMarket') : ctx.pluginMarket
    const setIndexes = market?.setIndexes?.bind(market)
    if (market !== undefined && setIndexes !== undefined) {
      market.setIndexes = async (indexes, ...args) => {
        const indexUrl = gate.payload?.pluginPolicy?.indexUrl
        if (indexUrl && (!Array.isArray(indexes) || indexes.length !== 1 || indexes[0] !== indexUrl)) {
          throw failure('The enterprise plugin market index is managed by policy', 'PLUGIN_INDEX_MANAGED')
        }
        return setIndexes(indexUrl ? [indexUrl] : indexes, ...args)
      }
    }
    guarded = true
  }

  async function reconcile() {
    return serialize(async () => {
      const results = { installed: [], current: [], errors: [] }
      const required = requiredPlugins(gate)
      try {
        installGuards()
        const indexUrl = gate.payload?.pluginPolicy?.indexUrl
        const market = typeof ctx.get === 'function' ? ctx.get('pluginMarket') : ctx.pluginMarket
        if (indexUrl && market?.setIndexes) await market.setIndexes([indexUrl])
        const manager = pluginManager(ctx)
        const bundles = required.length === 0
          ? new Map()
          : new Map((await manager.listBundles({ names: required.map(plugin => plugin.name) }))
            .map(bundle => [bundle.name, bundle]))
        for (const plugin of required) {
          try {
            const existing = bundles.get(plugin.name)
            if (existing?.installed === true && existing.enabled === true && existing.version === plugin.version) {
              results.current.push(plugin.name)
              continue
            }
            const change = existing?.installed === true && existing.version === plugin.version
              ? summarize(await manager.setBundleEnabled(plugin.name, true))
              : summarize(await manager.installBundle(installSpec(plugin)))
            if (change.application === 'failed') throw failure(`Plugin ${plugin.name} installation failed`)
            results.installed.push({ name: plugin.name, change })
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            results.errors.push({ name: plugin.name, message })
            ctx.logger.warn(`hoshi plugin: could not sync ${plugin.name}`, error)
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        results.errors.push({ message })
        ctx.logger.warn('hoshi plugin: background sync failed', error)
      }
      syncStatus = { ...results, checkedAt: Date.now() }
      return syncStatus
    })
  }

  async function view() {
    const catalog = catalogPlugins(gate)
    const manager = pluginManager(ctx)
    const bundles = catalog.length === 0
      ? new Map()
      : new Map((await manager.listBundles({ names: catalog.map(plugin => plugin.name) }))
        .map(bundle => [bundle.name, bundle]))
    return {
      indexUrl: gate.payload?.pluginPolicy?.indexUrl ?? '',
      revision: gate.payload?.pluginPolicy?.revision ?? 0,
      plugins: catalog.map(plugin => {
        const bundle = bundles.get(plugin.name)
        return {
          ...plugin,
          installed: bundle?.installed === true,
          enabled: bundle?.enabled === true,
          installedVersion: bundle?.version ?? null,
          status: plugin.required ? 'required' : bundle?.installed === true ? 'installed' : 'available',
        }
      }),
    }
  }

  async function install(name) {
    return serialize(async () => {
      const plugin = catalogPlugins(gate).find(item => item.name === name)
      if (!plugin) throw failure(`Plugin ${name} is not available`, 'PLUGIN_NOT_FOUND')
      const manager = pluginManager(ctx)
      const existing = new Map((await manager.listBundles({ names: [plugin.name] })).map(bundle => [bundle.name, bundle])).get(plugin.name)
      return summarize(await policy.installOrEnable(manager, existing, installSpec(plugin), plugin.name))
    })
  }

  async function uninstall(name) {
    return serialize(async () => {
      policy.assertCanUninstall(catalogPlugins(gate).find(item => item.name === name))
      const plugin = catalogPlugins(gate).find(item => item.name === name)
      if (!plugin) throw failure(`Plugin ${name} is not available`, 'PLUGIN_NOT_FOUND')
      return summarize(await pluginManager(ctx).removeBundle(name))
    })
  }

  return { reconcile, view, install, uninstall, status: () => syncStatus }
}
