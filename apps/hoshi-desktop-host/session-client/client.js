/** Hoshi Session actions: a native-style delete entry added outside official packages. */
window.__ModuleLoader__.load({
  id: '@deepseek-ai/hoshi-session-client',
  factory(require) {
    const { createElement, useEffect, useState } = require('react')
    const {
      Button, IconTrashOutlineRegular, Modal,
    } = require('@deepseek-ai/dsh-client-ui-primitives/client')

    const LOCALE = 'hoshiSessionActions'
    const DELETE_PATH = '/api/hoshi-sessions'
    const MENU_ID = 'hoshi-session-delete'
    const ICON_KEY = 'hoshi.session.delete'

    let pending = null
    const listeners = new Set()
    const publish = () => { for (const listener of listeners) listener(pending) }
    const requestDelete = (sessionId, displayTitle) => {
      pending = { sessionId, displayTitle: displayTitle || sessionId }
      publish()
    }
    const dismissDelete = () => {
      pending = null
      publish()
    }

    async function deleteSession(sessionId) {
      const response = await fetch(DELETE_PATH, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'delete', sessionId }),
      })
      const body = await response.json().catch(() => undefined)
      if (!response.ok) throw new Error(body?.message || `Session deletion failed (${response.status})`)
      return body
    }

    function DeleteSessionDialog({ t, afterDelete, isCurrent }) {
      const [request, setRequest] = useState(pending)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      useEffect(() => {
        const listener = value => { setRequest(value); if (value === null) { setBusy(false); setError('') } }
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }, [])
      if (request === null) return null
      const close = () => { if (!busy) dismissDelete() }
      const confirm = async () => {
        if (busy) return
        setBusy(true)
        setError('')
        const wasCurrentSession = isCurrent?.(request.sessionId) === true
        try {
          await deleteSession(request.sessionId)
          dismissDelete()
          if (wasCurrentSession) void afterDelete?.()
        } catch (cause) {
          setBusy(false)
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }
      return createElement(Modal, {
        open: true,
        tone: 'warning',
        title: t('delete.title'),
        description: t('delete.description', { title: request.displayTitle }),
        closeLabel: t('cancel'),
        onClose: close,
        footer: createElement('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
          createElement(Button, { variant: 'outline', disabled: busy, onClick: close }, t('cancel')),
          createElement(Button, { variant: 'primary', disabled: busy, onClick: () => { void confirm() } },
            busy ? t('delete.pending') : t('delete.action'))),
      }, error ? createElement('p', { role: 'alert', style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 13 } }, error) : null)
    }

    return {
      inject: ['contextMenus', 'locale', 'slots', 'sessions', 'uiSession', 'uiWorkspace'],
      apply(ctx) {
        const t = ctx.locale.bind(LOCALE)
        const sessions = ctx.get?.('sessions') ?? ctx.sessions
        const currentSessionId = () => ctx.uiSession?.adapter?.current?.getSnapshot?.()?.key
        const openFreshSession = async () => {
          try {
            await sessions?.refresh?.()
          } catch (cause) {
            console.warn('[hoshi-session-client] session list refresh after deletion failed:', cause)
          }
          try {
            ctx.uiWorkspace?.startSession?.()
          } catch (cause) {
            console.warn('[hoshi-session-client] new session navigation after deletion failed:', cause)
          }
        }
        ctx.effect(() => ctx.locale.register(LOCALE, {
          en: {
            cancel: 'Cancel',
            deleteSession: 'Delete session',
            'delete.title': 'Delete session',
            'delete.description': 'This permanently deletes “{title}” and its conversation history from this device.',
            'delete.action': 'Delete',
            'delete.pending': 'Deleting…',
          },
          zh: {
            cancel: '取消',
            deleteSession: '删除会话',
            'delete.title': '删除会话',
            'delete.description': '将从本机永久删除“{title}”及其对话记录。',
            'delete.action': '删除',
            'delete.pending': '删除中…',
          },
        }), 'hoshi-session-client: dictionaries')
        ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
          name: 'contextMenu.icon', key: ICON_KEY,
        }, IconTrashOutlineRegular))
        ctx.effect(() => ctx.contextMenus.register({
          id: MENU_ID,
          target: 'session',
          order: 650,
          observe: () => [],
          resolve: ({ sessionId, displayTitle }) => [{
            id: 'delete',
            label: t('deleteSession'),
            icon: { key: ICON_KEY },
            danger: true,
            separatorBefore: true,
            run: () => { requestDelete(sessionId, displayTitle) },
          }],
        }), 'hoshi-session-client: delete menu')
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'hoshi-session-delete',
          locale: LOCALE,
        }, props => createElement(DeleteSessionDialog, {
          ...props, afterDelete: openFreshSession, isCurrent: sessionId => currentSessionId() === sessionId,
        })))
      },
    }
  },
})
