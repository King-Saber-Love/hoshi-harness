import { HoshiGatewayError } from './errors.js'

function failure(message, code) {
  return new HoshiGatewayError(message, code)
}

/** Shared mutation and enterprise-policy rules for managed capabilities. */
export function createManagedBundlePolicy({ requiredCode, blockedCode = 'BUNDLE_BLOCKED' } = {}) {
  let tail = Promise.resolve()
  const serialize = operation => {
    const next = tail.catch(() => {}).then(operation)
    tail = next
    return next
  }
  const required = item => item?.required === true || item?.policy === 'required'
  const blocked = item => item?.policy === 'blocked'
  const assertCanUninstall = item => {
    if (required(item)) throw failure('This capability is required by enterprise policy', requiredCode ?? 'BUNDLE_REQUIRED')
  }
  const assertCanSetEnabled = (item, enabled) => {
    if (!enabled && required(item)) throw failure('This capability is required by enterprise policy', requiredCode ?? 'BUNDLE_REQUIRED')
    if (enabled && blocked(item)) throw failure('This capability is blocked by enterprise policy', blockedCode)
  }
  async function installOrEnable(manager, existing, spec, name) {
    if (existing?.installed === true && existing.enabled !== true) return manager.setBundleEnabled(name, true)
    if (existing?.installed === true) return existing
    return manager.installBundle(spec)
  }
  return { serialize, required, blocked, assertCanUninstall, assertCanSetEnabled, installOrEnable }
}
