import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createMarketConnectorClient,
  createMarketConnectorManager,
} from '../enterprise/connectors.js'

const GATEWAY = 'https://gateway.example.test'
const TOKEN = 'host-only-token'

function connector(slug: string, overrides: Record<string, unknown> = {}) {
  return {
    slug,
    name: slug,
    description: 'Test connector',
    category: '办公协作',
    icon: slug,
    packageName: `@deepseek-ai/dsh-${slug}`,
    version: '0.3.0',
    requiresAccount: true,
    policy: 'optional',
    enabled: true,
    ...overrides,
  }
}

function hostContext(manager: unknown) {
  return {
    logger: { warn: vi.fn() },
    get: (name: string) => name === 'pluginManager' ? manager : undefined,
  }
}

function fakePluginManager(initial: Record<string, { installed: boolean; enabled: boolean; version?: string }> = {}) {
  const bundles = new Map(Object.entries(initial))
  const manager = {
    listBundles: vi.fn(async ({ names }: { names?: string[] } = {}) =>
      (names ?? [...bundles.keys()]).flatMap((name) => {
        const bundle = bundles.get(name)
        return bundle ? [{ name, ...bundle }] : []
      })),
    installBundle: vi.fn(async (spec: string) => {
      const name = spec.replace(/@[^@/]+$/u, '')
      bundles.set(name, { installed: true, enabled: true, version: spec.slice(name.length + 1) })
      return { application: 'applied', changed: true }
    }),
    setBundleEnabled: vi.fn(async (name: string, enabled: boolean) => {
      const bundle = bundles.get(name)
      if (bundle) bundle.enabled = enabled
      return { application: 'applied', changed: true, enabled }
    }),
    removeBundle: vi.fn(async (name: string) => {
      bundles.delete(name)
      return { application: 'applied', changed: true }
    }),
  }
  return { manager, bundles }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('enterprise connector manager', () => {
  it('validates the Gateway connector catalog', async () => {
    const request = vi.fn(async () => Response.json({ connectors: [connector('feishu')] }))
    const client = createMarketConnectorClient({ gatewayUrl: GATEWAY, tokenOf: () => TOKEN, request })
    await expect(client.list()).resolves.toMatchObject([{ slug: 'feishu', policy: 'optional' }])
    expect(request).toHaveBeenCalledWith(
      `${GATEWAY}/api/v0/client/connectors`,
      expect.objectContaining({ headers: { authorization: `Bearer ${TOKEN}` } }),
    )

    const invalid = createMarketConnectorClient({
      gatewayUrl: GATEWAY,
      tokenOf: () => TOKEN,
      request: vi.fn(async () => Response.json({ connectors: [{ ...connector('bad'), policy: 'always' }] })),
    })
    await expect(invalid.list()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('reports connector status from the profile bundles', async () => {
    const catalog = [
      connector('feishu', { policy: 'required' }),
      connector('dingtalk'),
      connector('notion'),
      connector('linear', { policy: 'blocked' }),
    ]
    const { manager } = fakePluginManager({
      '@deepseek-ai/dsh-feishu': { installed: true, enabled: true, version: '0.3.0' },
      '@deepseek-ai/dsh-dingtalk': { installed: true, enabled: false, version: '0.3.0' },
      '@deepseek-ai/dsh-linear': { installed: true, enabled: true, version: '0.3.0' },
    })
    const connectors = createMarketConnectorManager({
      ctx: hostContext(manager),
      client: { list: async () => catalog },
    })

    const view = await connectors.view()
    expect(Object.fromEntries(view.connectors.map(item => [item.slug, item.status]))).toEqual({
      feishu: 'enabled',
      dingtalk: 'installed',
      notion: 'missing',
      linear: 'blocked',
    })
  })

  it('installs, toggles, and removes connectors while enforcing policy', async () => {
    const { manager, bundles } = fakePluginManager()
    const catalog = [
      connector('feishu', { policy: 'required' }),
      connector('dingtalk'),
      connector('linear', { policy: 'blocked' }),
    ]
    const connectors = createMarketConnectorManager({
      ctx: hostContext(manager),
      client: { list: async () => catalog },
    })

    const installed = await connectors.install('dingtalk')
    expect(installed.connector.status).toBe('enabled')
    expect(manager.installBundle).toHaveBeenCalledWith('@deepseek-ai/dsh-dingtalk@0.3.0')

    const disabled = await connectors.setEnabled('dingtalk', false)
    expect(disabled.connector.status).toBe('installed')
    expect(bundles.get('@deepseek-ai/dsh-dingtalk')?.enabled).toBe(false)

    await expect(connectors.install('linear')).rejects.toMatchObject({ code: 'CONNECTOR_BLOCKED' })
    await expect(connectors.setEnabled('linear', true)).rejects.toMatchObject({ code: 'CONNECTOR_BLOCKED' })

    await connectors.install('feishu')
    await expect(connectors.uninstall('feishu')).rejects.toMatchObject({ code: 'CONNECTOR_REQUIRED' })

    const removed = await connectors.uninstall('dingtalk')
    expect(removed.connector.status).toBe('missing')
    expect(manager.removeBundle).toHaveBeenCalledWith('@deepseek-ai/dsh-dingtalk')
  })

  it('reconciles required installs and blocked disables in the background', async () => {
    const { manager } = fakePluginManager({
      '@deepseek-ai/dsh-linear': { installed: true, enabled: true, version: '0.3.0' },
    })
    const catalog = [
      connector('feishu', { policy: 'required' }),
      connector('linear', { policy: 'blocked' }),
      connector('dingtalk'),
    ]
    const connectors = createMarketConnectorManager({
      ctx: hostContext(manager),
      client: { list: async () => catalog },
    })

    const status = await connectors.reconcile()
    expect(status.installed).toEqual(['feishu'])
    expect(status.disabled).toEqual(['linear'])
    expect(status.current).toEqual(['dingtalk'])
    expect(status.errors).toEqual([])
    expect(manager.installBundle).toHaveBeenCalledTimes(1)
    expect(manager.setBundleEnabled).toHaveBeenCalledWith('@deepseek-ai/dsh-linear', false)
  })

  it('reports missing plugin management instead of failing the view', async () => {
    const connectors = createMarketConnectorManager({
      ctx: hostContext(undefined),
      client: { list: async () => [connector('feishu')] },
    })
    const view = await connectors.view()
    expect(view.pluginError).toContain('Plugin management is unavailable')
    expect(view.connectors[0]).toMatchObject({ slug: 'feishu', status: 'missing' })
  })
})
