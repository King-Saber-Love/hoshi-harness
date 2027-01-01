/** Hoshi-owned destructive Session operation.
 *
 * The official Harness deliberately exposes archive only. This adapter keeps
 * deletion outside the official packages and coordinates the live Agent,
 * workspace accounting, and the JSONL persistence artifact in one operation.
 */
import { dirname } from 'node:path'
import { rm } from 'node:fs/promises'

const sessionHandleTrackers = new WeakMap()

export class HoshiSessionDeleteError extends Error {
  constructor(code, message, options) {
    super(message, options)
    this.name = 'HoshiSessionDeleteError'
    this.code = code
  }
}

/**
 * Capture the AgentHandle returned by the official AgentRegistry factory.
 *
 * The public `agents.get()` lookup intentionally exposes only an Agent. The
 * handle owns the lifecycle disposer that also detaches the Session registry
 * entry, so Hoshi keeps that capability at the Host boundary without changing
 * the official packages.
 */
export function installSessionHandleTracker(ctx) {
  const agents = ctx.get?.('agents') ?? ctx.agents
  if (agents === undefined || (typeof agents !== 'object' && typeof agents !== 'function')) {
    return { get: () => undefined, size: () => 0 }
  }
  const existing = sessionHandleTrackers.get(agents)
  if (existing !== undefined) return existing

  const handles = new Map()
  const wrapped = new Map()
  for (const method of ['create', 'resume', 'createFromData']) {
    const original = agents[method]
    if (typeof original !== 'function') continue
    const replacement = async function (...args) {
      const handle = await Reflect.apply(original, this, args)
      if (handle?.agent?.id !== undefined && typeof handle.dispose === 'function') {
        handles.set(handle.agent.id, handle)
      }
      return handle
    }
    agents[method] = replacement
    wrapped.set(method, { original, replacement })
  }

  const tracker = {
    get: sessionId => handles.get(sessionId),
    size: () => handles.size,
  }
  sessionHandleTrackers.set(agents, tracker)

  const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
    if (handles.get(agent.id)?.agent === agent) handles.delete(agent.id)
  })
  ctx.effect(() => () => {
    offDisposed?.()
    for (const [method, { original, replacement }] of wrapped) {
      if (agents[method] === replacement) agents[method] = original
    }
    handles.clear()
    sessionHandleTrackers.delete(agents)
  }, 'hoshi session handle tracker')
  return tracker
}

function assertSessionId(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw new HoshiSessionDeleteError('INVALID_SESSION_ID', 'Session ID is invalid.')
  }
  return value
}

async function stopLiveAgent(ctx, sessionId, agent, handle) {
  if (agent === undefined) return
  try {
    if (handle !== undefined && typeof handle.dispose === 'function') {
      await handle.dispose()
    } else {
      // This fallback handles agents created before the tracker was mounted.
      // The lifecycle handle is required for a complete registry detach.
      agent.cancel({ kind: 'disposed' })
      await agent.whenIdle()
      const fiber = agent.ctx?.fiber
      if (fiber === undefined || typeof fiber.dispose !== 'function') {
        throw new Error('live Agent does not expose a disposable scope')
      }
      await fiber.dispose()
    }
  } catch (error) {
    throw new HoshiSessionDeleteError(
      'SESSION_STOP_FAILED',
      `Cannot stop Session "${sessionId}" before deletion.`,
      { cause: error },
    )
  }
  if (ctx.sessions?.get(sessionId) !== undefined || ctx.agents?.get(sessionId) !== undefined) {
    throw new HoshiSessionDeleteError(
      'SESSION_STOP_FAILED',
      `Session "${sessionId}" is still active.`,
    )
  }
}

function jsonlArtifactDirectory(snapshot, sessionId) {
  const location = snapshot?.location
  if (location === undefined) return false
  if (location.kind !== 'jsonl' || typeof location.path !== 'string' || location.path.length === 0) {
    throw new HoshiSessionDeleteError(
      'SESSION_DELETE_UNSUPPORTED',
      `Session "${sessionId}" uses a persistence backend Hoshi cannot delete safely.`,
    )
  }
  const directory = dirname(location.path)
  if (directory === location.path) {
    throw new HoshiSessionDeleteError('SESSION_DELETE_UNSUPPORTED', 'Session artifact path is invalid.')
  }
  return directory
}

async function removeJsonlArtifact(snapshot, sessionId) {
  const directory = jsonlArtifactDirectory(snapshot, sessionId)
  if (directory === false) return false
  try {
    await rm(directory, { recursive: true, force: true })
  } catch (error) {
    throw new HoshiSessionDeleteError(
      'SESSION_DELETE_FAILED',
      `Cannot remove the stored Session "${sessionId}".`,
      { cause: error },
    )
  }
  return true
}

async function detachFromWorkspaces(ctx, sessionId) {
  const registry = ctx.workspaceRegistry
  if (registry === undefined) return
  for (const workspace of registry.list()) await workspace.detachSession(sessionId)
  await registry.unarchiveSession(sessionId)
  await registry.unpinSession(sessionId)
}

/**
 * Delete one Hoshi Session and all of its local workspace references.
 *
 * A live Agent is stopped through its scoped lifecycle before storage is
 * touched. A cold JSONL Session is removed directly from its backend-owned
 * artifact path. The official remote Session list is notified for cold rows.
 */
export async function deleteHoshiSession(ctx, value, options = {}) {
  const sessionId = assertSessionId(value)
  const persistence = ctx.sessionPersistence
  const liveSession = ctx.sessions?.get(sessionId)
  const agent = ctx.agents?.get(sessionId)
  const before = await persistence.stat(sessionId)
  if (before === undefined && liveSession === undefined && agent === undefined) {
    throw new HoshiSessionDeleteError('SESSION_NOT_FOUND', `Session "${sessionId}" was not found.`)
  }
  if (before !== undefined) jsonlArtifactDirectory(before, sessionId)

  await stopLiveAgent(ctx, sessionId, agent, options.handleOf?.(sessionId))
  const after = await persistence.stat(sessionId)
  const snapshot = after ?? before
  // Validate the backend before mutating workspace state. Hoshi currently
  // supports the JSONL artifact returned by the desktop profile.
  jsonlArtifactDirectory(snapshot, sessionId)
  await detachFromWorkspaces(ctx, sessionId)
  const removedArtifact = await removeJsonlArtifact(snapshot, sessionId)

  // An active Agent normally publishes this edge during scoped teardown. Cold
  // Sessions have no lifecycle owner, so publish the remote removal here.
  if (agent === undefined) {
    try {
      ctx.emit('api-session/removed', sessionId)
    } catch (error) {
      // The artifact is already gone. A failing observer must not report the
      // completed deletion as an HTTP failure or make the user retry it.
      ctx.logger?.warn?.(`hoshi session: removal notification failed for "${sessionId}": ${String(error)}`)
    }
  }
  return { deleted: true, sessionId, removedArtifact }
}
