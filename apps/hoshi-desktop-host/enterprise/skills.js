/** Gateway skill transport and managed installation into Harness user-level skill directories. */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { HoshiGatewayError } from './errors.js'

const MANIFEST_NAME = 'hoshi-market-skills.json'
const MAX_FILES = 256
const MAX_BUNDLE_BYTES = 50 * 1024 * 1024
/** Unchanged installed skills are fully re-checksummed at most this often. */
const FULL_VERIFY_INTERVAL_MS = 24 * 60 * 60 * 1000
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u

function failure(message, code = 'INVALID_RESPONSE') {
  return new HoshiGatewayError(message, code)
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateSlug(value) {
  if (typeof value !== 'string' || value.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value)) {
    throw failure('Gateway returned an invalid skill identifier')
  }
  return value
}

function validateVersion(value) {
  const match = typeof value === 'string' ? VERSION_PATTERN.exec(value) : null
  if (!match || value.length > 128
    || match.slice(1, 4).some(part => !Number.isSafeInteger(Number(part)))
    || match[4]?.split('.').some(part => /^\d+$/u.test(part) && part.length > 1 && part.startsWith('0'))) {
    throw failure('Gateway returned an invalid skill version')
  }
  return value
}

function validVersion(value) {
  try {
    validateVersion(value)
    return true
  } catch {
    return false
  }
}

export function compareSkillVersions(left, right) {
  const leftMatch = VERSION_PATTERN.exec(validateVersion(left))
  const rightMatch = VERSION_PATTERN.exec(validateVersion(right))
  for (let index = 1; index <= 3; index += 1) {
    const difference = Number(leftMatch[index]) - Number(rightMatch[index])
    if (difference) return difference
  }
  const leftPre = leftMatch[4]
  const rightPre = rightMatch[4]
  if (leftPre === rightPre) return 0
  if (leftPre === undefined) return 1
  if (rightPre === undefined) return -1
  const a = leftPre.split('.')
  const b = rightPre.split('.')
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if (a[index] === undefined) return -1
    if (b[index] === undefined) return 1
    if (a[index] === b[index]) continue
    const aNumber = /^\d+$/u.test(a[index]) ? Number(a[index]) : undefined
    const bNumber = /^\d+$/u.test(b[index]) ? Number(b[index]) : undefined
    if (aNumber !== undefined && bNumber !== undefined) return aNumber - bNumber
    if (aNumber !== undefined) return -1
    if (bNumber !== undefined) return 1
    return a[index] < b[index] ? -1 : 1
  }
  return 0
}

function safeRelativePath(value) {
  if (typeof value !== 'string' || value.length > 240 || value.includes('\\') || value.includes('\0')
    || /[<>:"|?*]/u.test(value) || value.startsWith('/') || value.endsWith('/') || value.endsWith('.')
    || value.endsWith(' ')) return false
  const segments = value.split('/')
  if (segments.some(part => !part || part === '.' || part === '..'
    || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu.test(part))) return false
  return true
}

function normalizeFiles(input) {
  if (!object(input)) throw failure('Gateway returned an invalid skill bundle')
  const paths = Object.keys(input).sort()
  if (paths.length === 0 || paths.length > MAX_FILES) throw failure('Gateway returned an invalid skill file count')
  const lowered = new Set()
  const files = Object.create(null)
  let bytes = 0
  for (const path of paths) {
    if (!safeRelativePath(path)) {
      throw failure('Gateway returned an unsafe skill file path')
    }
    const key = path.toLocaleLowerCase('en-US')
    if (lowered.has(key)) throw failure('Gateway returned colliding skill file paths')
    lowered.add(key)
    const value = input[path]
    if (typeof value === 'string') {
      if (Buffer.from(value, 'utf8').toString('utf8') !== value) {
        throw failure('Gateway returned invalid Unicode skill text')
      }
      bytes += Buffer.byteLength(value, 'utf8')
      files[path] = value
    } else if (object(value) && value.encoding === 'base64' && typeof value.content === 'string'
      && Object.keys(value).length === 2) {
      const content = Buffer.from(value.content, 'base64')
      if (content.toString('base64') !== value.content) {
        throw failure('Gateway returned invalid base64 skill content')
      }
      bytes += content.length
      files[path] = { encoding: 'base64', content: value.content }
    } else {
      throw failure('Gateway returned an unsupported skill file')
    }
    if (bytes > MAX_BUNDLE_BYTES) throw failure('Gateway skill bundle exceeds 50 MiB')
  }
  if (typeof files['SKILL.md'] !== 'string' || !files['SKILL.md'].trim()) {
    throw failure('Gateway skill bundle is missing SKILL.md')
  }
  for (const path of paths) {
    const segments = path.toLocaleLowerCase('en-US').split('/')
    for (let index = 1; index < segments.length; index += 1) {
      if (lowered.has(segments.slice(0, index).join('/'))) {
        throw failure('Gateway skill bundle contains conflicting file paths')
      }
    }
  }
  return files
}

function checksum(files) {
  const canonical = Object.fromEntries(Object.keys(files).sort().map(path => [path, files[path]]))
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}

function marketSkill(value, includeFiles = false) {
  if (!object(value) || typeof value.name !== 'string' || typeof value.description !== 'string'
    || typeof value.category !== 'string' || typeof value.builtin !== 'boolean'
    || typeof value.enabled !== 'boolean' || typeof value.checksum !== 'string'
    || !/^[a-f0-9]{64}$/u.test(value.checksum)) {
    throw failure('Gateway returned invalid skill metadata')
  }
  const skill = {
    slug: validateSlug(value.slug),
    name: value.name,
    description: value.description,
    category: value.category,
    builtin: value.builtin,
    enabled: value.enabled,
    version: validateVersion(value.version),
    checksum: value.checksum,
  }
  if (includeFiles) {
    skill.files = normalizeFiles(value.files)
    if (checksum(skill.files) !== skill.checksum) throw failure('Gateway skill bundle checksum did not match')
  }
  return skill
}

/** Authenticated client for the Gateway market skill API. */
export function createMarketSkillClient({ gatewayUrl, tokenOf, request = fetch, timeoutMs = 10_000 }) {
  async function call(path) {
    const token = tokenOf()
    if (!token) throw failure('Enterprise session is not signed in', 'NOT_SIGNED_IN')
    let response
    try {
      response = await request(`${gatewayUrl}${path}`, {
        headers: { authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (cause) {
      throw new HoshiGatewayError('Skill gateway is unavailable', 'GATEWAY_UNAVAILABLE', { cause })
    }
    if (response.status === 401) throw failure('Enterprise session was revoked', 'NOT_SIGNED_IN')
    let body
    try {
      body = await response.json()
    } catch (cause) {
      throw new HoshiGatewayError('Skill gateway returned an unusable response', 'INVALID_RESPONSE', { cause })
    }
    if (!response.ok) {
      throw failure(body?.message || `Skill request failed (${response.status})`)
    }
    return body
  }

  return {
    async list() {
      const body = await call('/api/v0/client/skills')
      if (!Array.isArray(body?.skills)) throw failure('Gateway returned an invalid skill catalog')
      const skills = body.skills.map(skill => marketSkill(skill))
      if (new Set(skills.map(skill => skill.slug)).size !== skills.length) {
        throw failure('Gateway returned duplicate skill identifiers')
      }
      return skills
    },
    async get(slug) {
      const body = await call(`/api/v0/client/skills/${encodeURIComponent(slug)}`)
      const skill = marketSkill(body?.skill, true)
      if (skill.slug !== slug) throw failure('Gateway returned a different skill than requested')
      return skill
    },
  }
}

function within(base, target) {
  const path = relative(base, target)
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

function manifestRecord(document, label) {
  if (!object(document) || document.version !== 1 || !object(document.skills)) {
    throw new Error(`Hoshi skill manifest is invalid: ${label}`)
  }
  for (const [slug, entry] of Object.entries(document.skills)) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(slug) || !object(entry)
      || !validVersion(entry.version)
      || typeof entry.checksum !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.checksum)) {
      throw new Error(`Hoshi skill manifest contains an invalid entry: ${label}`)
    }
  }
  return document
}

async function readManifest(filePath) {
  try {
    return manifestRecord(JSON.parse(await readFile(filePath, 'utf8')), filePath)
  } catch (error) {
    if (error?.code === 'ENOENT') return { version: 1, skills: {} }
    if (error instanceof SyntaxError) throw new Error(`Hoshi skill manifest is invalid JSON: ${filePath}`, { cause: error })
    throw error
  }
}

async function writeManifest(filePath, document) {
  await mkdir(dirname(filePath), { recursive: true })
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temporaryPath, JSON.stringify(document, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  try {
    await rename(temporaryPath, filePath)
  } catch (error) {
    await rm(temporaryPath, { force: true })
    throw error
  }
}

async function directoryFiles(directory) {
  const result = Object.create(null)
  async function visit(current, relativeDirectory) {
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name
      if (!safeRelativePath(relativePath)) throw failure('Managed skill contains an unsafe path', 'SKILL_MODIFIED')
      const fullPath = join(current, entry.name)
      if (entry.isSymbolicLink()) throw failure('Managed skill contains a symbolic link', 'SKILL_MODIFIED')
      if (entry.isDirectory()) {
        await visit(fullPath, relativePath)
      } else if (entry.isFile()) {
        const content = await readFile(fullPath)
        try {
          result[relativePath] = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content)
        } catch {
          result[relativePath] = { encoding: 'base64', content: content.toString('base64') }
        }
      } else {
        throw failure('Managed skill contains an unsupported file', 'SKILL_MODIFIED')
      }
    }
  }
  await visit(directory, '')
  return result
}

async function managedDirectoryChecksum(directory) {
  let files
  try {
    files = normalizeFiles(await directoryFiles(directory))
  } catch (error) {
    if (error instanceof HoshiGatewayError) {
      throw failure('The installed skill was changed locally; update was not applied', 'SKILL_MODIFIED')
    }
    throw error
  }
  return checksum(files)
}

function marketDirectoryForSkill(skill, skillRoot) {
  if (typeof skill.path !== 'string') return undefined
  const directory = relative(skillRoot, dirname(skill.path))
  if (!directory || directory === '.' || directory.includes(sep) || directory.startsWith('..')
    || isAbsolute(directory)) return undefined
  return directory
}

/** Manage Gateway-owned bundles while leaving unrelated user skills untouched. */
export function createMarketSkillManager({ ctx, client, dshHome }) {
  if (typeof dshHome !== 'string' || !isAbsolute(dshHome)) {
    throw new TypeError('Hoshi market skill directory must be absolute')
  }
  const skillRoot = resolve(dshHome, 'skills')
  const manifestPath = join(dshHome, MANIFEST_NAME)
  let mutationTail = Promise.resolve()
  let syncStatus
  let lastVerifiedAt = 0

  function serialize(operation) {
    const next = mutationTail.catch(() => {}).then(operation)
    mutationTail = next
    return next
  }

  async function installBundle(rawBundle, knownLocalSkills) {
    const bundle = marketSkill(rawBundle, true)
    const manifest = await readManifest(manifestPath)
    const managed = manifest.skills[bundle.slug]
    const local = knownLocalSkills ?? await localSkills()
    if (local.some(skill => skill.name === bundle.slug
      && marketDirectoryForSkill(skill, skillRoot) !== bundle.slug)) {
      throw failure(`A user-level skill already exists with the name "${bundle.slug}"`, 'SKILL_EXISTS')
    }
    if (managed && managed.version === bundle.version && managed.checksum !== bundle.checksum) {
      throw failure('Gateway changed a published skill without increasing its version', 'SKILL_VERSION_COLLISION')
    }
    if (managed && compareSkillVersions(bundle.version, managed.version) < 0) {
      throw failure('Gateway skill version is older than the installed version', 'SKILL_VERSION_OLDER')
    }

    await mkdir(skillRoot, { recursive: true })
    const target = resolve(skillRoot, bundle.slug)
    if (!within(skillRoot, target)) throw failure('Invalid skill installation path')
    let targetExists = false
    try {
      const info = await lstat(target)
      if (!info.isDirectory() || info.isSymbolicLink()) {
        throw failure('Skill installation path is not a regular directory', 'SKILL_EXISTS')
      }
      targetExists = true
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    if (targetExists && !managed) {
      throw failure(`A user skill already exists with the name "${bundle.slug}"`, 'SKILL_EXISTS')
    }
    if (targetExists && managed) {
      if (await managedDirectoryChecksum(target) !== managed.checksum) {
        throw failure(`The installed skill "${bundle.slug}" was changed locally; update was not applied`, 'SKILL_MODIFIED')
      }
      if (managed.version === bundle.version) return { ...bundle, installed: false, alreadyCurrent: true }
    }

    const stage = join(dshHome, `.hoshi-skill-stage-${bundle.slug}-${randomUUID()}`)
    const backup = join(dshHome, `.hoshi-skill-backup-${bundle.slug}-${randomUUID()}`)
    await mkdir(stage, { recursive: false })
    let oldMoved = false
    let newMoved = false
    try {
      for (const [path, content] of Object.entries(bundle.files)) {
        const destination = resolve(stage, ...path.split('/'))
        if (!within(stage, destination)) throw failure('Invalid skill file path')
        await mkdir(dirname(destination), { recursive: true })
        const fileContent = typeof content === 'string'
          ? Buffer.from(content, 'utf8')
          : Buffer.from(content.content, 'base64')
        await writeFile(destination, fileContent, { flag: 'wx', mode: 0o600 })
      }
      if (targetExists) {
        await rename(target, backup)
        oldMoved = true
      }
      await rename(stage, target)
      newMoved = true
      const nextManifest = {
        version: 1,
        skills: {
          ...manifest.skills,
          [bundle.slug]: { version: bundle.version, checksum: bundle.checksum },
        },
      }
      await writeManifest(manifestPath, nextManifest)
    } catch (error) {
      if (newMoved) await rm(target, { recursive: true, force: true })
      if (oldMoved) await rename(backup, target)
      await rm(stage, { recursive: true, force: true })
      throw error
    }
    if (oldMoved) {
      try {
        await rm(backup, { recursive: true, force: true })
      } catch (error) {
        ctx.logger.warn('hoshi skill: previous skill backup could not be removed', error)
      }
    }
    return { ...bundle, installed: true, alreadyCurrent: false }
  }

  async function install(slug) {
    const requestedSlug = validateSlug(slug)
    return serialize(async () => {
      const bundle = await client.get(requestedSlug)
      if (bundle.slug !== requestedSlug) throw failure('Gateway returned a different skill than requested')
      return installBundle(bundle)
    })
  }

  async function localSkills() {
    const skills = await ctx.skills.list()
    return skills.filter(skill => skill.source === 'user-dsh' || skill.source === 'user-agents')
  }

  async function reconcile(options = {}) {
    return serialize(async () => {
      const results = { installed: [], updated: [], current: [], errors: [] }
      const fullVerify = options.verify === true || Date.now() - lastVerifiedAt >= FULL_VERIFY_INTERVAL_MS
      let catalogLoaded = false
      try {
        const [catalog, manifest, local] = await Promise.all([
          client.list(), readManifest(manifestPath), localSkills(),
        ])
        catalogLoaded = true
        for (const metadata of catalog) {
          const managed = manifest.skills[metadata.slug]
          if (!metadata.builtin && !managed) continue
          try {
            if (managed && metadata.version === managed.version && metadata.checksum === managed.checksum) {
              const target = resolve(skillRoot, metadata.slug)
              try {
                const info = await lstat(target)
                if (!info.isDirectory() || info.isSymbolicLink()) {
                  throw failure('Managed skill installation path is not a regular directory', 'SKILL_MODIFIED')
                }
                if (fullVerify && await managedDirectoryChecksum(target) !== managed.checksum) {
                  throw failure(`The installed skill "${metadata.slug}" was changed locally; update was not applied`, 'SKILL_MODIFIED')
                }
                results.current.push(metadata.slug)
                continue
              } catch (error) {
                if (error?.code !== 'ENOENT') throw error
              }
            }
            const bundle = await client.get(metadata.slug)
            if (bundle.slug !== metadata.slug) throw failure('Gateway returned a different skill than requested')
            const result = await installBundle(bundle, local)
            if (result.alreadyCurrent) results.current.push(metadata.slug)
            else if (managed) results.updated.push(metadata.slug)
            else results.installed.push(metadata.slug)
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            results.errors.push({ slug: metadata.slug, message })
            ctx.logger.warn(`hoshi skill: could not sync ${metadata.slug}`, error)
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        results.errors.push({ message })
        ctx.logger.warn('hoshi skill: market sync failed', error)
      }
      if (fullVerify && catalogLoaded) lastVerifiedAt = Date.now()
      syncStatus = { ...results, checkedAt: Date.now() }
      return syncStatus
    })
  }

  async function view() {
    const [skills, manifest] = await Promise.all([localSkills(), readManifest(manifestPath)])
    let catalog = []
    let marketError
    try {
      catalog = await client.list()
    } catch (error) {
      marketError = error instanceof Error ? error.message : String(error)
      ctx.logger.warn('hoshi skill: market catalog could not be loaded', error)
    }
    return {
      localSkills: skills.map(skill => {
        const relativeDirectory = marketDirectoryForSkill(skill, skillRoot)
        if (!relativeDirectory || !manifest.skills[relativeDirectory]) return skill
        return {
          ...skill,
          managedSlug: relativeDirectory,
          managedVersion: manifest.skills[relativeDirectory].version,
        }
      }),
      marketSkills: await Promise.all(catalog.map(async skill => {
        const installed = manifest.skills[skill.slug]
        let installedVersion = installed?.version ?? null
        let installConflict = installed !== undefined
          && (compareSkillVersions(skill.version, installed.version) < 0
            || (skill.version === installed.version && skill.checksum !== installed.checksum))
        const target = resolve(skillRoot, skill.slug)
        if (skills.some(local => local.name === skill.slug
          && marketDirectoryForSkill(local, skillRoot) !== skill.slug)) installConflict = true
        try {
          const info = await lstat(target)
          if (!info.isDirectory() || info.isSymbolicLink() || !installed) {
            installConflict = true
          }
        } catch (error) {
          if (error?.code === 'ENOENT') installedVersion = null
          else installConflict = true
        }
        return {
          ...skill,
          installedVersion,
          installConflict,
          updateAvailable: !installConflict && installedVersion !== null
            && compareSkillVersions(skill.version, installedVersion) > 0,
        }
      })),
      syncStatus,
      marketError,
    }
  }

  return { install, localSkills, reconcile, view }
}

const ACTIONS = new Set(['view', 'install', 'sync'])

/** Handle one local `/api/hoshi-skills` request from the renderer. */
export async function handleMarketSkillRequest(manager, request) {
  let body
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: 'invalid_request', message: 'Body must be a JSON object' }, { status: 400 })
  }
  if (!object(body) || !ACTIONS.has(body.action)) {
    return Response.json({ error: 'invalid_request', message: 'Unknown action' }, { status: 400 })
  }
  try {
    switch (body.action) {
      case 'view':
        return Response.json(await manager.view())
      case 'install': {
        const skill = await manager.install(body.slug)
        return Response.json({ skill })
      }
      case 'sync':
        return Response.json({ syncStatus: await manager.reconcile({ verify: true }) })
    }
  } catch (error) {
    if (error instanceof HoshiGatewayError) {
      const status = error.code === 'NOT_SIGNED_IN' ? 401
        : error.code.startsWith('SKILL_') ? 409 : 502
      return Response.json({ error: error.code, message: error.message }, { status })
    }
    return Response.json({ error: 'internal_error', message: 'Skill operation failed' }, { status: 500 })
  }
}
