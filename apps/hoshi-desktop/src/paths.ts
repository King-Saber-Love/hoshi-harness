/** Filesystem ownership for the Electron-managed desktop installation. */

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { expandHomePath, resolveDshHome } from '@deepseek-ai/dsh-home-paths'

/** Default Hoshi user-data home under the OS home. */
export function defaultHoshiHome(): string {
  return join(homedir(), '.hoshi')
}

/** Default Hoshi shared agent root under the OS home. */
export function defaultHoshiAgentsHome(): string {
  return join(homedir(), '.hoshi-agents')
}

/**
 * Fill unset or blank Hoshi home variables without overriding explicit values.
 * @param environment - Process environment to update in place.
 * @returns the same environment for caller composition.
 */
export function applyHoshiHomeDefaults(environment: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (environment.DSH_HOME === undefined || environment.DSH_HOME.trim() === '') {
    environment.DSH_HOME = defaultHoshiHome()
  }
  if (environment.DSH_AGENTS_HOME === undefined || environment.DSH_AGENTS_HOME.trim() === '') {
    environment.DSH_AGENTS_HOME = defaultHoshiAgentsHome()
  }
  return environment
}

/**
 * Resolve the Hoshi agent root from an explicit environment value or the Hoshi default.
 * @param environment - Environment used for the lookup.
 * @returns an absolute shared agent root.
 */
export function resolveHoshiAgentsHome(environment: NodeJS.ProcessEnv = process.env): string {
  const configured = environment.DSH_AGENTS_HOME
  return configured === undefined || configured.trim() === ''
    ? defaultHoshiAgentsHome()
    : resolve(expandHomePath(configured))
}

/** Stable desktop installation paths under the shared Harness home. */
export interface DesktopPaths {
  readonly profile: string
  readonly lock: string
}

/**
 * Resolve every Electron-owned path without changing the shared data roots.
 * @param dshHome - Harness home shared with npm-installed dsh.
 * @returns immutable desktop path set.
 */
export function resolveDesktopPaths(dshHome: string = resolveDshHome()): DesktopPaths {
  return {
    profile: join(dshHome, 'profiles', 'hoshi'),
    lock: join(dshHome, 'profiles', 'hoshi', 'lock'),
  }
}
