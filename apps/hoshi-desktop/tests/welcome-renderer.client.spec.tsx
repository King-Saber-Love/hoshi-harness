// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { Welcome } from '../src/client/WelcomePage.tsx'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveDesktopLocale } from '../src/locale.ts'
import type { WelcomeNotice, WelcomeSessionState, WelcomeSignInResult } from '../src/welcome-api.ts'

const html = readFileSync(join(import.meta.dirname, '../renderer/welcome.html'), 'utf8')
afterEach(cleanup)

function mount(language = 'zh-CN', takeNotice = vi.fn<() => Promise<WelcomeNotice | undefined>>().mockResolvedValue(undefined)) {
  cleanup()
  const stopAccount = vi.fn()
  let onState: ((state: WelcomeSessionState) => void) | undefined
  const api = {
    ...resolveDesktopLocale(language),
    takeNotice,
    analytics: vi.fn(async (_event: string, _attributes: object) => {}),
    analyticsEnabled: async () => true,
    onAccountState: vi.fn((listener: (state: WelcomeSessionState) => void) => { onState = listener; return stopAccount }),
    signIn: vi.fn<(username: string, password: string) => Promise<WelcomeSignInResult>>().mockResolvedValue({ ok: true }),
  }
  const mounted = render(<Welcome api={api} />)
  const username = document.querySelector<HTMLInputElement>('#username-input')!
  const password = document.querySelector<HTMLInputElement>('#password-input')!
  const button = (id: string) => document.querySelector<HTMLButtonElement>(id)!
  const enter = (name: string, secret: string) => {
    fireEvent.change(username, { target: { value: name } })
    fireEvent.change(password, { target: { value: secret } })
  }
  const submit = () => fireEvent.submit(document.querySelector('form')!)
  return { api, username, password, button, enter, submit,
    onState: (state: WelcomeSessionState) => act(() => onState?.(state)),
    stopAccount, unmount: mounted.unmount }
}

describe('enterprise welcome presentation', () => {
  it.each(['zh-CN', 'en'])('renders the %s enterprise form without official account choices', (language) => {
    const view = mount(language)
    expect(html).toContain('welcome.css')
    expect(html).toContain("default-src 'none'")
    expect(html).toContain("form-action 'none'")
    expect([...html.matchAll(/>([^<]*\p{L}[^<]*)</gu)]).toEqual([])
    expect(document.documentElement.lang).toBe(language)
    expect(document.querySelector('img')!.getAttribute('src')).toBe('assets/welcome-brand.svg')
    expect(document.querySelector('main')!.getAttribute('aria-labelledby')).toBe('enterprise-title')
    expect(document.getElementById('enterprise-title')!.textContent).toBe(view.api.messages.enterpriseTitle)
    expect(view.username.placeholder).toBe(view.api.messages.enterpriseUsername)
    expect(view.password.placeholder).toBe(view.api.messages.enterprisePassword)
    expect(view.password.type).toBe('password')
    expect(view.button('#sign-in').textContent).toBe(view.api.messages.enterpriseSignIn)
    expect(document.querySelector('#api-key')).toBeNull()
    expect(document.querySelector('#key-form')).toBeNull()
    expect(document.querySelector('#auth-page')).toBeNull()
    expect(view.api.analytics).toHaveBeenCalledWith('auth_page_view', {})
  })

  it('sends one trimmed username and the password, then clears the password', async () => {
    const view = mount()
    const pending = Promise.withResolvers<WelcomeSignInResult>()
    view.api.signIn.mockReturnValue(pending.promise)
    view.enter('  alice  ', 'company-secret')
    view.submit()
    view.submit()
    expect(view.api.signIn).toHaveBeenCalledExactlyOnceWith('alice', 'company-secret')
    expect(view.button('#sign-in').disabled).toBe(true)
    expect(view.button('#sign-in').textContent).toBe(view.api.messages.enterpriseSigningIn)
    pending.resolve({ ok: true })
    await vi.waitFor(() => { expect(view.password.value).toBe('') })
    expect(view.api.analytics).toHaveBeenCalledWith('auth_page_click', { button_name: 'sign_in' })
  })

  it.each([['', 'secret'], ['alice', ''], ['   ', '']])('rejects blank input before sending it: %s / %s', (name, secret) => {
    const view = mount()
    view.enter(name, secret)
    view.submit()
    expect(view.api.signIn).not.toHaveBeenCalled()
    expect(document.querySelector<HTMLElement>('#key-error')!.hidden).toBe(false)
    expect(document.querySelector<HTMLElement>('#key-error')!.textContent).toBe(view.api.messages.enterpriseBlank)
    expect(view.username.getAttribute('aria-invalid')).toBe('true')
  })

  it('shows the gateway message after a refused sign-in and clears it on the next edit', async () => {
    const view = mount()
    view.api.signIn.mockResolvedValue({ ok: false, message: 'Username or password is incorrect.' })
    view.enter('alice', 'wrong')
    view.submit()
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLElement>('#key-error')!.textContent).toBe('Username or password is incorrect.')
    })
    expect(view.password.value).toBe('wrong')
    fireEvent.change(view.password, { target: { value: 'again' } })
    expect(document.querySelector<HTMLElement>('#key-error')!.hidden).toBe(true)
  })

  it('reports an unreachable gateway when the IPC call rejects', async () => {
    const view = mount()
    view.api.signIn.mockRejectedValue(new Error('channel closed'))
    view.enter('alice', 'secret')
    view.submit()
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLElement>('#key-error')!.textContent).toBe(view.api.messages.enterpriseUnavailable)
    })
    expect(view.button('#sign-in').disabled).toBe(false)
  })

  it('shows the session-expired notice and rechecks it on a signed-out state', async () => {
    const takeNotice = vi.fn<() => Promise<WelcomeNotice | undefined>>().mockResolvedValue('session-expired')
    const view = mount('zh-CN', takeNotice)
    await vi.waitFor(() => { expect(document.body.textContent).toContain(view.api.messages.enterpriseSessionExpired) })
    view.onState({ loggedIn: false })
    expect(takeNotice).toHaveBeenCalledTimes(2)
  })

  it('unsubscribes from session snapshots on unmount', () => {
    const view = mount()
    view.unmount()
    expect(view.stopAccount).toHaveBeenCalledOnce()
  })
})
