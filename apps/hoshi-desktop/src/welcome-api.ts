/** Operations available to the isolated native welcome renderer. */

import type { ProductEventMap } from '@deepseek-ai/dsh-client-product-analytics/types'
import type { DesktopLocale } from './locale.ts'

/** Private native welcome channels, installed only while its window exists. */
export const WELCOME_IPC = {
  signIn: 'dsh-welcome:sign-in',
  analytics: 'dsh-welcome:analytics',
  analyticsEnabled: 'dsh-welcome:analytics-enabled',
  state: 'dsh-welcome:state',
  takeNotice: 'dsh-welcome:take-notice',
} as const

/** Sign-in outcome with displayable copy and no credential material. */
export type WelcomeSignInResult = { readonly ok: true } | { readonly ok: false; readonly message: string }

/** One-time notification retained by the main process until Welcome receives it. */
export type WelcomeNotice = 'session-expired'

/** Safe enterprise session facts delivered to the renderer. */
export interface WelcomeSessionState {
  readonly loggedIn: boolean
}

type WelcomeEventName = 'auth_page_view' | 'auth_page_click'

/** Host-owned operations used by the welcome window. */
export interface WelcomeOperations {
  /** @param eventName - allowed welcome event. @param attributes - approved fields without credentials. */
  analytics?<K extends WelcomeEventName>(eventName: K, attributes: ProductEventMap[K]): Promise<void>
  /** @returns the Host's current effective collection policy. */
  analyticsEnabled(): Promise<boolean>
  /** @returns the pending notification, clearing it before another renderer can receive it. */
  takeNotice(): Promise<WelcomeNotice | undefined>
  /**
   * Hand enterprise credentials to the main process; the renderer never sees a token.
   * @param username - enterprise account name.
   * @param password - enterprise account password.
   * @returns a safe outcome without provider diagnostics.
   */
  signIn(username: string, password: string): Promise<WelcomeSignInResult>
}

/** The renderer receives localized copy, sign-in operations and safe session snapshots. */
export type WelcomeApi = DesktopLocale & WelcomeOperations & {
  /** @param listener - safe session snapshot recipient. @returns subscription disposer. */
  onAccountState(listener: (state: WelcomeSessionState) => void): () => void
}

/** Authentication facts supplied at cold start or after a completed sign-out. */
export interface WelcomeAuthentication {
  readonly loggedIn: boolean
}

/**
 * Decide whether a startup or sign-out requires the welcome entry.
 * @param authentication - current enterprise session facts.
 * @returns true only when no enterprise session is live.
 */
export function needsWelcome(authentication: WelcomeAuthentication): boolean {
  return !authentication.loggedIn
}
