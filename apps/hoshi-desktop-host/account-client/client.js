/** Hoshi sidebar account menu: the signed-in enterprise identity and the sign-out action. */
window.__ModuleLoader__.load({
  id: '@deepseek-ai/hoshi-account-client',
  factory(require) {
    const { createElement, useCallback, useEffect, useRef, useState } = require('react')
    const { Menu, IconSettingsOutlineRegular, IconUserOutlineRegular } = require('@deepseek-ai/dsh-client-ui-primitives/client')
    const LOCALE = 'hoshiAccount'

    /** Routes the Host owns for the enterprise session. */
    const SESSION_PATH = '/hoshi/session'
    const LOGOUT_PATH = '/hoshi/logout'

    /** Styles the launcher row and its menu card. */
    const STYLE = `
.hoshi-account-root { flex: 1; min-width: 0; }
.hoshi-account-root[data-inset='true'] { margin-inline: 2px; }
.hoshi-account-anchor { width: 100%; }
.hoshi-account-trigger { user-select: none; display: flex; align-items: center; width: 100%; height: 44px; gap: 8px; padding: 6px; border: 0; border-radius: var(--dsw-radius-md); background: transparent; background-clip: border-box; color: var(--dsw-alias-label-primary); font: inherit; font-size: 14px; cursor: pointer; box-sizing: border-box; }
.hoshi-account-trigger[data-collapsed='true'] { width: 36px; height: 36px; justify-content: center; gap: 0; padding: 0; }
@media (hover: hover) { .hoshi-account-trigger:hover { background-color: var(--dsw-alias-interactive-bg-hover); } }
.hoshi-account-avatar { display: flex; align-items: center; justify-content: center; flex: none; width: 24px; height: 24px; border-radius: 50%; corner-shape: round; background: var(--dsw-alias-bg-skeleton); color: var(--dsw-alias-label-tertiary); }
.hoshi-account-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

    function StarMark({ size }) {
      return createElement('svg', {
        width: size,
        height: size,
        viewBox: '-5 -1 36 36',
        fill: 'none',
        'aria-hidden': true,
      },
        createElement('path', { d: 'M13 0C15.5 9.5 20.5 14.5 30 17C20.5 19.5 15.5 24.5 13 34C10.5 24.5 5.5 19.5 -4 17C5.5 14.5 10.5 9.5 13 0Z', fill: 'var(--dsw-alias-label-primary, currentColor)' }),
        createElement('circle', { cx: 27, cy: 4, r: 3.5, fill: '#6b83f2' }),
      )
    }

    /**
     * Read the Host's enterprise session facts.
     * @returns the signed-in identity, or undefined when the Host holds no session.
     */
    async function readSession() {
      const response = await fetch(SESSION_PATH, { credentials: 'same-origin', cache: 'no-store' })
      if (!response.ok) return undefined
      const body = await response.json().catch(() => undefined)
      if (typeof body !== 'object' || body === null || body.loggedIn !== true) return undefined
      const user = body.user
      if (typeof user !== 'object' || user === null) return undefined
      const name = typeof user.displayName === 'string' && user.displayName !== ''
        ? user.displayName
        : typeof user.username === 'string' && user.username !== '' ? user.username : undefined
      return name === undefined ? undefined : { name }
    }

    /**
     * The Desktop shell's sign-out operation, absent outside the Desktop application.
     * @returns the shell operation, or undefined.
     */
    function desktopSignOut() {
      const desktop = globalThis.dshDesktop
      return desktop !== undefined && typeof desktop.signOut === 'function' ? desktop.signOut : undefined
    }

    /**
     * Revoke the enterprise session at the Host.
     * @returns whether the Host confirmed the revocation.
     */
    async function requestSignOut() {
      // The Desktop shell owns the session lifetime and returns the application to the
      // enterprise entry; a browser surface revokes the session at the Host directly.
      const shell = desktopSignOut()
      if (shell !== undefined) return shell()
      const response = await fetch(LOGOUT_PATH, { method: 'POST', credentials: 'same-origin', cache: 'no-store' })
      if (!response.ok) return false
      const body = await response.json().catch(() => undefined)
      return typeof body === 'object' && body !== null && body.ok === true
    }

    function AccountMenu({ wide, openSettings, t }) {
      const [session, setSession] = useState(undefined)
      const [open, setOpen] = useState(false)
      const [busy, setBusy] = useState(false)
      const trigger = useRef(null)

      useEffect(() => {
        let cancelled = false
        let generation = 0
        const refresh = () => {
          const current = ++generation
          void readSession().then((value) => {
            if (!cancelled && current === generation) setSession(value)
          }).catch(() => {})
        }
        const onVisible = () => {
          if (document.visibilityState === 'visible') refresh()
        }
        refresh()
        document.addEventListener('visibilitychange', onVisible)
        window.addEventListener('focus', refresh)
        return () => {
          cancelled = true
          document.removeEventListener('visibilitychange', onVisible)
          window.removeEventListener('focus', refresh)
        }
      }, [])

      const signOut = useCallback(async () => {
        setBusy(true)
        setOpen(false)
        try {
          const confirmed = await requestSignOut()
          // The Desktop shell returns the application to the enterprise entry itself.
          // A browser surface reloads onto the login page the Host serves for it.
          if (confirmed && desktopSignOut() === undefined) {
            globalThis.location?.reload?.()
          }
        } catch (_error) {
          // A failed request leaves the workspace as it was, so no reload follows.
        } finally {
          setBusy(false)
        }
      }, [])

      const select = useCallback((id) => {
        if (id === 'settings') {
          setOpen(false)
          trigger.current?.focus()
          openSettings()
          return
        }
        void signOut()
      }, [openSettings, signOut])

      const label = session?.name ?? t('more')
      return createElement('div', {
        className: 'hoshi-account-root',
        'data-inset': session !== undefined && wide ? 'true' : undefined,
      },
        createElement(Menu, {
          open,
          side: 'top',
          portal: true,
          autoFocus: true,
          className: 'hoshi-account-anchor',
          anchor: createElement('button', {
            ref: trigger,
            type: 'button',
            className: 'hoshi-account-trigger',
            'data-collapsed': wide ? undefined : 'true',
            'aria-label': t('menu'),
            'aria-haspopup': 'menu',
            'aria-expanded': open,
            onClick: () => { setOpen((value) => !value) },
          },
            createElement('span', { className: 'hoshi-account-avatar' }, createElement(StarMark, { size: 16 })),
            wide ? createElement('span', { className: 'hoshi-account-label' }, label) : undefined,
          ),
          items: [
            { id: 'settings', label: t('settings'), icon: createElement(IconSettingsOutlineRegular, { size: 14 }) },
            { id: 'signout', label: t('signOut'), icon: createElement(IconUserOutlineRegular, { size: 14 }), disabled: busy },
          ],
          onClose: () => { setOpen(false) },
          onSelect: select,
        }),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-hoshi-account', '')
          style.textContent = STYLE
          document.head.append(style)
          return () => { style.remove() }
        }, 'hoshi-account-client: styles')
        ctx.effect(() => ctx.locale.register(LOCALE, {
          en: { 'more': 'More', 'menu': 'Account menu', 'settings': 'Settings', 'signOut': 'Sign out' },
          zh: { 'more': '更多', 'menu': '账号菜单', 'settings': '设置', 'signOut': '退出登录' },
        }), 'hoshi-account-client: dictionaries')
        ctx.slots.inject('settings.launcher', () =>
          ctx.slots.register({ name: 'settings.launcher', locale: LOCALE }, AccountMenu))
      },
    }
  },
})
