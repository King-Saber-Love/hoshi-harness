import { mkdtemp, mkdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  deleteHoshiSession,
  HoshiSessionDeleteError,
  installSessionHandleTracker,
} from '../enterprise/session-delete.js'

async function artifactPath(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'hoshi-session-delete-'))
  const path = join(root, 'project', 'session-1', 'session-v4.jsonl')
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, 'session')
  return path
}

function contextFor(path: string, snapshots: readonly unknown[]) {
  const workspace = { detachSession: vi.fn(async () => {}) }
  let current = 0
  const ctx = {
    sessionPersistence: { stat: vi.fn(async () => snapshots[current++] ?? undefined) },
    sessions: { get: vi.fn(() => undefined) },
    agents: { get: vi.fn(() => undefined) },
    workspaceRegistry: {
      list: vi.fn(() => [workspace]),
      unarchiveSession: vi.fn(async () => {}),
      unpinSession: vi.fn(async () => {}),
    },
    emit: vi.fn(),
  }
  return { ctx, workspace }
}

function jsonlSnapshot(path: string) {
  return { location: { kind: 'jsonl', path } }
}

it('deletes a cold JSONL session, cleans workspace state, and emits removal', async () => {
  const path = await artifactPath()
  const { ctx, workspace } = contextFor(path, [jsonlSnapshot(path), undefined])

  await expect(deleteHoshiSession(ctx as never, 'session-1')).resolves.toMatchObject({ deleted: true })
  await expect(stat(dirname(path))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(workspace.detachSession).toHaveBeenCalledWith('session-1')
  expect(ctx.workspaceRegistry.unarchiveSession).toHaveBeenCalledWith('session-1')
  expect(ctx.workspaceRegistry.unpinSession).toHaveBeenCalledWith('session-1')
  expect(ctx.emit).toHaveBeenCalledWith('api-session/removed', 'session-1')

})

it('stops a live agent before deleting its artifact and avoids a duplicate removal edge', async () => {
  const path = await artifactPath()
  const { ctx } = contextFor(path, [jsonlSnapshot(path), undefined])
  const agent = {
    cancel: vi.fn(),
    whenIdle: vi.fn(async () => {}),
    ctx: { fiber: { dispose: vi.fn(async () => {}) } },
  }
  ctx.agents.get.mockReturnValueOnce(agent).mockReturnValue(undefined)
  ctx.sessions.get.mockReturnValueOnce({ id: 'session-1' }).mockReturnValue(undefined)

  await expect(deleteHoshiSession(ctx as never, 'session-1')).resolves.toMatchObject({ deleted: true })
  expect(agent.cancel).toHaveBeenCalledWith({ kind: 'disposed' })
  expect(agent.whenIdle).toHaveBeenCalled()
  expect(agent.ctx.fiber.dispose).toHaveBeenCalled()
  expect(ctx.emit).not.toHaveBeenCalled()

})

it('captures and disposes the AgentHandle so live registries are detached', async () => {
  const path = await artifactPath()
  const { ctx } = contextFor(path, [jsonlSnapshot(path), undefined])
  const liveAgent = { id: 'session-1', cancel: vi.fn(), whenIdle: vi.fn(async () => {}) }
  let active: typeof liveAgent | undefined = liveAgent
  const handle = {
    agent: liveAgent,
    dispose: vi.fn(async () => { active = undefined }),
  }
  const agents = {
    create: vi.fn(async () => handle),
    resume: vi.fn(async () => handle),
    get: vi.fn(() => active),
  }
  const listeners = new Set<(...args: never[]) => void>()
  const host = {
    ...ctx,
    agents,
    get: vi.fn((name: string) => name === 'agents' ? agents : undefined),
    on: vi.fn((_event: string, callback: (...args: never[]) => void) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    }),
    effect: vi.fn(() => () => {}),
  }
  const tracker = installSessionHandleTracker(host as never)
  await agents.resume({})
  expect(tracker.get('session-1')).toBe(handle)
  await expect(deleteHoshiSession(host as never, 'session-1', { handleOf: tracker.get })).resolves.toMatchObject({ deleted: true })
  expect(handle.dispose).toHaveBeenCalledOnce()
  expect(liveAgent.cancel).not.toHaveBeenCalled()
})

it('refuses unknown and unsupported sessions without touching workspace state', async () => {
  const path = await artifactPath()
  const { ctx, workspace } = contextFor(path, [undefined])
  await expect(deleteHoshiSession(ctx as never, 'missing'))
    .rejects.toMatchObject({ code: 'SESSION_NOT_FOUND' })
  expect(workspace.detachSession).not.toHaveBeenCalled()

  const unsupported = contextFor(path, [{ location: { kind: 'sqlite', path: 'ignored' } }])
  await expect(deleteHoshiSession(unsupported.ctx as never, 'session-1'))
    .rejects.toMatchObject({ code: 'SESSION_DELETE_UNSUPPORTED' })
  expect(unsupported.workspace.detachSession).not.toHaveBeenCalled()
})

it('rejects an invalid session id before consulting persistence', async () => {
  const path = await artifactPath()
  const { ctx } = contextFor(path, [])
  await expect(deleteHoshiSession(ctx as never, '')).rejects.toBeInstanceOf(HoshiSessionDeleteError)
  expect(ctx.sessionPersistence.stat).not.toHaveBeenCalled()
})
