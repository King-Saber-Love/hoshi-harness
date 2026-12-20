/** Map gateway provider configuration onto Harness credential references and custom pi-ai routes. */
import { providerType } from './protocol.js'
import { HoshiGatewayError } from './errors.js'

/** Settings namespace whose volatile `providers` dictionary owns custom routes. */
const SETTINGS_NS = 'llm-pi-ai'

/** Prefix marking every route this gate owns, so sign-out never withdraws a user-added route. */
const ROUTE_PREFIX = 'hoshi-'

/** Wire protocol each gateway provider type routes to. */
const API_BY_TYPE = {
  deepseek: 'openai-completions',
  'openai-compatible': 'openai-completions',
  custom: 'openai-completions',
  anthropic: 'anthropic-messages',
}

/**
 * Build the custom route for one gateway provider. The id stays lowercase and hyphenated so the derived
 * credential reference is a POSIX identifier and the route cannot collide with an installed catalog name.
 * @param id - gateway provider id.
 * @returns the route key owned by this gate.
 */
export function routeFor(id) {
  const slug = id.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '')
  return `${ROUTE_PREFIX}${slug}`
}

/**
 * Build the credential reference for a route, matching the Models page convention.
 * @param route - custom route key.
 * @returns the credential reference named in the profile's `apiKeyEnv`.
 */
export function keyRefFor(route) {
  return `${route.toUpperCase().replace(/[^A-Z0-9]+/gu, '_')}_API_KEY`
}

/**
 * Build the provider registrations one login response supplies.
 * @param providers - validated gateway providers, each with at most one enabled key.
 * @returns credential references, route keys, key values, models and pi-ai profiles.
 */
export function providerPlan(providers) {
  const usable = providers.filter(provider => provider.enabled
    && provider.keys.some(key => key.enabled && key.apiKey !== ''))
  const seen = new Set()
  return usable.map(provider => {
    const route = routeFor(provider.id)
    if (seen.has(route)) {
      throw new HoshiGatewayError(`Gateway providers collide on route ${route}`, 'INVALID_RESPONSE')
    }
    seen.add(route)
    const type = providerType(provider.type)
    const key = provider.keys.find(candidate => candidate.enabled && candidate.apiKey !== '')
    const ref = keyRefFor(route)
    return {
      ref,
      route,
      apiKey: key.apiKey,
      models: provider.models,
      profile: {
        displayName: provider.name || provider.id,
        api: API_BY_TYPE[type],
        baseURL: provider.baseUrl,
        apiKeyEnv: ref,
        models: provider.models.map(id => ({ id, name: id })),
      },
    }
  })
}

/**
 * Publish the delivered providers as custom routes and store their keys.
 * @param ctx - plugin context owning settings and credentials.
 * @param plan - provider registrations from {@link providerPlan}.
 * @returns after every route and key is stored.
 */
export async function registerPlan(ctx, plan) {
  const stored = []
  try {
    for (const item of plan) {
      await ctx.settings.mutate(SETTINGS_NS, [
        { op: 'set', path: ['providers', item.route], value: item.profile },
      ])
      await ctx.credentials.set(item.ref, item.apiKey)
      stored.push(item)
    }
  } catch (error) {
    await withdrawPlan(ctx, stored)
    throw error
  }
}

/**
 * Withdraw the routes and credentials a plan published. A user-added route is never in the plan, so it
 * survives sign-out even when it shares the same pi-ai settings namespace.
 * @param ctx - plugin context owning settings and credentials.
 * @param plan - provider registrations to withdraw.
 * @returns after the references and routes are removed.
 */
export async function withdrawPlan(ctx, plan) {
  for (const item of plan) {
    await ctx.settings.mutate(SETTINGS_NS, [
      { op: 'unset', path: ['providers', item.route] },
    ])
    await ctx.credentials.unset(item.ref)
  }
}
