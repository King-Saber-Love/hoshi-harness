/** Desktop welcome presentation; enterprise credentials stay in the preload. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SyntheticEvent } from 'react'
import { Toast } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Toast.tsx'
import type { WelcomeApi } from '../welcome-api.ts'

/**
 * Render the enterprise sign-in form inside the shell-owned native welcome window.
 * @param props.api - isolated preload API; no token or provider key reaches the renderer.
 * @returns the branded welcome page with fixed bottom actions.
 */
export function Welcome({ api }: { api: WelcomeApi }) {
  const { messages: m } = api
  const [expiryNotice, setExpiryNotice] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const mounted = useRef(true)
  const usernameInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    mounted.current = true
    document.documentElement.lang = api.id
    document.title = m.welcomeTitle
    const takeNotice = (): void => {
      void api.takeNotice().then((notice) => {
        if (mounted.current && notice === 'session-expired') setExpiryNotice(true)
      }).catch((_closedChannel: unknown) => {
        // A closed Welcome IPC channel must not interrupt the sign-in page.
      })
    }
    takeNotice()
    void api.analytics?.('auth_page_view', {})
    const stop = api.onAccountState((state) => { if (!state.loggedIn) takeNotice() })
    usernameInput.current?.focus()
    return () => { mounted.current = false; stop() }
  }, [api, m.welcomeTitle])

  async function signIn(event: SyntheticEvent) {
    event.preventDefault()
    if (busyRef.current) return
    const name = username.trim()
    if (name === '' || password === '') {
      setError(m.enterpriseBlank)
      usernameInput.current?.focus()
      return
    }
    void api.analytics?.('auth_page_click', { button_name: 'sign_in' })
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      const result = await api.signIn(name, password)
      if (!mounted.current) return
      // A successful sign-in opens the workspace from the main process, which closes this window.
      if (result.ok) setPassword('')
      else setError(result.message || m.enterpriseFailed)
    } catch {
      if (mounted.current) setError(m.enterpriseUnavailable)
    } finally {
      busyRef.current = false
      if (mounted.current) setBusy(false)
    }
  }

  const dismissExpiry = useCallback((): void => { setExpiryNotice(false) }, [])

  return <>
    {expiryNotice && <Toast text={m.enterpriseSessionExpired} onDone={dismissExpiry} />}
    <div className="titlebar" aria-hidden="true" />
    <main className="welcome" aria-labelledby="enterprise-title">
      <img className="brand" src="assets/welcome-brand.svg" alt={m.welcomeBrand} width="472" height="40" />
      <section className="enterprise-intro">
        <div className="tagline">
          <h1><span>{m.welcomeTaglineBefore}</span><em>{m.welcomeTaglineBrand}</em><span>{m.welcomeTaglineAfter}</span></h1>
          <p id="welcome-description">{m.welcomeDescription}</p>
        </div>
        <form id="enterprise-form" className="enterprise-form" noValidate onSubmit={(event) => { void signIn(event) }} aria-busy={busy}>
          <header className="key-heading"><h1 id="enterprise-title">{m.enterpriseTitle}</h1><p id="enterprise-description">{m.enterpriseDescription}</p></header>
          <div className="key-field">
            <label className="visually-hidden" htmlFor="username-input">{m.enterpriseUsername}</label>
            <input ref={usernameInput} id="username-input" type="text" autoComplete="username" autoCapitalize="off" spellCheck={false}
              aria-describedby="enterprise-description key-error" aria-invalid={error !== ''} placeholder={m.enterpriseUsername}
              value={username} disabled={busy} onChange={(event) => { setUsername(event.target.value); setError('') }} />
          </div>
          <div className="key-field">
            <label className="visually-hidden" htmlFor="password-input">{m.enterprisePassword}</label>
            <input id="password-input" type="password" autoComplete="current-password"
              aria-describedby="key-error" aria-invalid={error !== ''} placeholder={m.enterprisePassword}
              value={password} disabled={busy} onChange={(event) => { setPassword(event.target.value); setError('') }} />
          </div>
          <p id="key-error" className="key-error" role="alert" hidden={error === ''}>{error}</p>
        </form>
      </section>
      <div className="actions">
        <button id="sign-in" className="primary" type="submit" form="enterprise-form" disabled={busy}>
          {busy ? m.enterpriseSigningIn : m.enterpriseSignIn}
        </button>
      </div>
    </main>
  </>
}
