/** Native welcome backend reads the enterprise gate and shared settings without credential values. */
import { describe, expect, it, vi } from 'vitest'
import { connectDesktopWelcome } from '../src/welcome-backend.ts'

function transport(options: { preference?: string; theme?: string; loggedIn?: boolean; sessionFails?: boolean } = {}) {
  const namespaces = [
    { ns: 'locale', value: options.preference === undefined ? {} : { preference: options.preference } },
    { ns: 'ui-theme', value: { preference: options.theme ?? 'system' } },
  ]
  const send = vi.fn<NonNullable<Parameters<typeof connectDesktopWelcome>[2]>>(async (input, init) => {
    const path = new URL(input).pathname
    if (path === '/hoshi/session') {
      return options.sessionFails === true
        ? new Response('unavailable', { status: 503 })
        : Response.json({ loggedIn: options.loggedIn ?? true, expiresAt: Date.now() + 1000 })
    }
    if (path === '/hoshi/login') return Response.json({ ok: true })
    if (path === '/hoshi/logout') return Response.json({ ok: true, confirmed: true })
    const { rpcId, method } = JSON.parse(init!.body as string) as { rpcId: string; method: string }
    const value = method === 'settings/describe' ? { namespaces }
      : method === 'productAnalytics/enabled' ? true : undefined
    return Response.json({ type: 'server-response', rpcId, result: { ok: true, value } })
  })
  return { send, namespaces }
}

const url = 'http://127.0.0.1:19387/'
const cookie = 'dsh-desktop-session=private'

describe('desktop welcome enterprise operations', () => {
  it.each(['light', 'dark', 'system'] as const)('reads the live %s theme and the enterprise session', async (theme) => {
    const host = transport({ theme })
    const backend = connectDesktopWelcome(url, cookie, host.send)
    expect(await backend.read()).toEqual({ loggedIn: true, localePreference: null, themePreference: theme })
    expect(host.send.mock.calls.filter(([input]) => input.endsWith('/api/settings/describe'))).toHaveLength(1)
    expect(host.send.mock.calls.filter(([input]) => input.endsWith('/hoshi/session'))).toHaveLength(1)
    host.namespaces[1]!.value.preference = 'system'
    expect(await backend.read()).toMatchObject({ themePreference: 'system' })
  })

  it('falls back for an invalid optional theme without blocking startup metadata', async () => {
    const host = transport({ theme: 'invalid' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await connectDesktopWelcome(url, cookie, host.send).read()).toMatchObject({
        loggedIn: true, themePreference: 'system',
      })
      expect(warn).toHaveBeenCalledOnce()
    } finally { warn.mockRestore() }
  })

  it('treats a failed or signed-out session route as signed out', async () => {
    const offline = connectDesktopWelcome(url, cookie, transport({ sessionFails: true }).send)
    expect(await offline.read()).toMatchObject({ loggedIn: false })
    const signedOut = connectDesktopWelcome(url, cookie, transport({ loggedIn: false }).send)
    expect(await signedOut.read()).toMatchObject({ loggedIn: false })
  })

  it('submits credentials to the Host gate with the explicit private cookie', async () => {
    const host = transport()
    const backend = connectDesktopWelcome(url, cookie, host.send)
    expect(await backend.signIn('alice', 'secret')).toEqual({ ok: true })
    const [input, init] = host.send.mock.calls.at(-1)!
    expect(input).toBe('http://127.0.0.1:19387/hoshi/login')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { cookie, 'content-type': 'application/json' } })
    expect(init).not.toHaveProperty('credentials')
    expect(JSON.parse(init!.body as string)).toEqual({ username: 'alice', password: 'secret' })
  })

  it('returns a gateway message without credential diagnostics on a refused sign-in', async () => {
    const { send } = transport()
    send.mockResolvedValueOnce(Response.json({ ok: false, message: 'Username or password is incorrect.' }, { status: 401 }))
    const backend = connectDesktopWelcome(url, cookie, send)
    expect(await backend.signIn('alice', 'wrong')).toEqual({ ok: false, message: 'Username or password is incorrect.' })
    send.mockRejectedValueOnce(new Error('private credential sk-must-not-leak'))
    expect(await backend.signIn('alice', 'secret')).toEqual({
      ok: false, message: 'Enterprise gateway is unavailable. Please try again.',
    })
  })

  it('revokes the enterprise session at the Host with the explicit private cookie', async () => {
    const host = transport()
    const backend = connectDesktopWelcome(url, cookie, host.send)
    expect(await backend.signOut()).toBe(true)
    const [input, init] = host.send.mock.calls.at(-1)!
    expect(input).toBe('http://127.0.0.1:19387/hoshi/logout')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { cookie } })
    host.send.mockResolvedValueOnce(Response.json({ ok: false }, { status: 500 }))
    expect(await backend.signOut()).toBe(false)
  })

  it('reads the explicit language preference with one settings request', async () => {
    const host = transport({ preference: 'zh' })
    const backend = connectDesktopWelcome(url, cookie, host.send)
    host.send.mockClear()
    expect(await backend.readLocalePreference()).toBe('zh')
    expect(host.send).toHaveBeenCalledOnce()
    expect(host.send.mock.calls[0]![0]).toContain('/api/settings/describe')
  })

  it('sends the cookie explicitly on every request and rejects unmatched RPC envelopes', async () => {
    const host = transport()
    const backend = connectDesktopWelcome(url, cookie, host.send)
    expect(await backend.analyticsEnabled()).toBe(true)
    for (const [input, init] of host.send.mock.calls) {
      expect(input).toMatch(/^http:\/\/127\.0\.0\.1:19387\/(api|hoshi)\//u)
      expect(init).toMatchObject({ redirect: 'error', headers: { cookie } })
      expect(init).not.toHaveProperty('credentials')
    }
    host.send.mockResolvedValueOnce(Response.json({ type: 'server-response', rpcId: 'other', result: { ok: true } }))
    await expect(backend.readLocalePreference()).rejects.toThrow('Web RPC failed')
  })

  it('submits native analytics through authenticated RPC with a bounded request', async () => {
    const host = transport()
    const backend = connectDesktopWelcome(url, cookie, host.send)
    const event = { eventName: 'desktop_app_launch' as const, timestamp: 100, attributes: {} }
    await backend.report(event)
    const [input, init] = host.send.mock.calls.at(-1)!
    expect(input).toBe('http://127.0.0.1:19387/api/productAnalytics/report')
    expect(init?.headers).toMatchObject({ cookie })
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(JSON.parse(init!.body as string)).toMatchObject({ payload: { args: { event } } })
  })
})
