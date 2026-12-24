import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  compareSkillVersions,
  createMarketSkillClient,
  createMarketSkillManager,
} from '../enterprise/skills.js'

const GATEWAY = 'https://gateway.example.test'
const TOKEN = 'host-only-token'
const temporaryDirectories: string[] = []
type SkillFile = string | { encoding: 'base64'; content: string }

async function temporaryHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'hoshi-market-skills-'))
  temporaryDirectories.push(home)
  return home
}

function bundle(
  slug: string,
  version: string,
  content = `---\nname: ${slug}\ndescription: test\n---\n\n${version}`,
  extraFiles: Record<string, SkillFile> = {},
) {
  const files: Record<string, SkillFile> = { 'SKILL.md': content, 'references/guide.md': 'Guide.', ...extraFiles }
  const canonical = Object.fromEntries(Object.keys(files).sort().map(path => [path, files[path]]))
  const checksum = createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
  return {
    slug,
    name: slug,
    description: 'Test skill',
    category: 'testing',
    builtin: false,
    enabled: true,
    version,
    checksum,
    files,
  }
}

function hostContext() {
  return {
    logger: { warn: vi.fn() },
    skills: {
      list: vi.fn(async () => [
        { name: 'mine', description: 'User DSH skill', source: 'user-dsh' },
        { name: 'agents', description: 'User Agents skill', source: 'user-agents' },
        { name: 'workspace-only', description: 'not managed', source: 'project-dsh' },
      ]),
    },
  }
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory =>
    rm(directory, { recursive: true, force: true })))
})

describe('market skill client and installation', () => {
  it('uses the Host-only bearer token and validates the Gateway response', async () => {
    const skill = bundle('meeting-notes', '1.0.0')
    const request = vi.fn(async () => Response.json({ skills: [skill] }))
    const client = createMarketSkillClient({ gatewayUrl: GATEWAY, tokenOf: () => TOKEN, request })

    await expect(client.list()).resolves.toMatchObject([{ slug: 'meeting-notes', version: '1.0.0' }])
    expect(request).toHaveBeenCalledWith(
      `${GATEWAY}/api/v0/client/skills`,
      expect.objectContaining({ headers: { authorization: `Bearer ${TOKEN}` }, redirect: 'error' }),
    )
  })

  it('installs a validated bundle into the user skill root and only lists user-level sources', async () => {
    const home = await temporaryHome()
    const ctx = hostContext()
    const skill = bundle('meeting-notes', '1.0.0')
    const client = { list: async () => [skill], get: async () => skill }
    const manager = createMarketSkillManager({ ctx, client, dshHome: home })

    const result = await manager.install('meeting-notes')
    expect(result.installed).toBe(true)
    expect(await readFile(join(home, 'skills', 'meeting-notes', 'SKILL.md'), 'utf8')).toBe(skill.files['SKILL.md'])
    expect(await readFile(join(home, 'skills', 'meeting-notes', 'references', 'guide.md'), 'utf8')).toBe('Guide.')

    const view = await manager.view()
    expect(view.localSkills.map(item => item.name)).toEqual(['mine', 'agents'])
    expect(view.marketSkills[0]).toMatchObject({ slug: 'meeting-notes', installedVersion: '1.0.0' })
  })

  it('preserves binary resources in uploaded skill bundles', async () => {
    const home = await temporaryHome()
    const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])
    const skill = bundle('image-guides', '1.0.0', undefined, {
      'assets/guide.png': { encoding: 'base64', content: image.toString('base64') },
    })
    const manager = createMarketSkillManager({
      ctx: hostContext(),
      client: { list: async () => [skill], get: async () => skill },
      dshHome: home,
    })

    await manager.install('image-guides')
    expect(await readFile(join(home, 'skills', 'image-guides', 'assets', 'guide.png'))).toEqual(image)
    expect((await manager.view()).marketSkills[0]).toMatchObject({ installedVersion: '1.0.0' })
  })

  it('does not overwrite unrelated user skills or accept traversal paths', async () => {
    const home = await temporaryHome()
    const skillRoot = join(home, 'skills')
    await mkdir(join(skillRoot, 'third-party'), { recursive: true })
    await writeFile(join(skillRoot, 'third-party', 'SKILL.md'), 'Third-party content')
    const normal = bundle('third-party', '1.0.0')
    const malicious = bundle('unsafe', '1.0.0')
    malicious.files = { ...malicious.files, '../outside.md': 'outside' }
    malicious.checksum = createHash('sha256').update(JSON.stringify(malicious.files)).digest('hex')
    const client = {
      list: async () => [normal, malicious],
      get: async slug => slug === 'unsafe' ? malicious : normal,
    }
    const manager = createMarketSkillManager({ ctx: hostContext(), client, dshHome: home })

    const view = await manager.view()
    expect(view.marketSkills.find(item => item.slug === 'third-party')?.installConflict).toBe(true)
    await expect(manager.install('third-party')).rejects.toMatchObject({ code: 'SKILL_EXISTS' })
    await expect(manager.install('unsafe')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    expect(await readFile(join(skillRoot, 'third-party', 'SKILL.md'), 'utf8')).toBe('Third-party content')
    expect(await readFile(join(home, 'outside.md')).catch(() => undefined)).toBeUndefined()

    const sameNameSkill = bundle('agents', '1.0.0')
    const collisionManager = createMarketSkillManager({
      ctx: hostContext(),
      client: { list: async () => [sameNameSkill], get: async () => sameNameSkill },
      dshHome: home,
    })
    await expect(collisionManager.install('agents')).rejects.toMatchObject({ code: 'SKILL_EXISTS' })
  })

  it('auto-installs built-ins and updates managed versions, but refuses local edits', async () => {
    const home = await temporaryHome()
    const oldMarket = bundle('release-notes', '1.0.0')
    const currentBuiltin = { ...bundle('hoshi-basics', '1.1.0'), builtin: true }
    const currentMarket = bundle('release-notes', '1.1.0')
    const versions = new Map([
      ['hoshi-basics', currentBuiltin],
      ['release-notes', oldMarket],
    ])
    const client = {
      list: async () => [...versions.values()],
      get: async slug => versions.get(slug),
    }
    const manager = createMarketSkillManager({ ctx: hostContext(), client, dshHome: home })

    let status = await manager.reconcile()
    expect(status.installed.sort()).toEqual(['hoshi-basics'])
    expect(await readFile(join(home, 'skills', 'hoshi-basics', 'SKILL.md'), 'utf8')).toContain('1.1.0')

    await manager.install('release-notes')
    versions.set('release-notes', currentMarket)
    status = await manager.reconcile()
    expect(status.updated).toEqual(['release-notes'])
    expect(await readFile(join(home, 'skills', 'release-notes', 'SKILL.md'), 'utf8')).toContain('1.1.0')

    await writeFile(join(home, 'skills', 'release-notes', 'SKILL.md'), 'edited locally')
    versions.set('release-notes', bundle('release-notes', '1.2.0'))
    status = await manager.reconcile()
    expect(status.errors).toMatchObject([{ slug: 'release-notes' }])
    expect(status.updated).toEqual([])
    expect(await readFile(join(home, 'skills', 'release-notes', 'SKILL.md'), 'utf8')).toBe('edited locally')
  })

  it('does not treat UTF-8 BOM text as a local edit after installing a built-in', async () => {
    const home = await temporaryHome()
    const builtin = {
      ...bundle('bom-aware', '1.0.0', undefined, { 'SOURCE.txt': '\uFEFFUpstream source.' }),
      builtin: true,
    }
    const client = { list: async () => [builtin], get: async () => builtin }
    const manager = createMarketSkillManager({ ctx: hostContext(), client, dshHome: home })

    const first = await manager.reconcile()
    expect(first.installed).toEqual(['bom-aware'])

    const second = await manager.reconcile()
    expect(second.current).toEqual(['bom-aware'])
    expect(second.errors).toEqual([])
  })

  it('skips the full checksum of unchanged skills until a verifying sync is due', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-24T00:00:00Z'))
      const home = await temporaryHome()
      const skill = { ...bundle('release-notes', '1.0.0'), builtin: true }
      const client = { list: async () => [skill], get: async () => skill }
      const manager = createMarketSkillManager({ ctx: hostContext(), client, dshHome: home })

      expect((await manager.reconcile()).installed).toEqual(['release-notes'])
      await writeFile(join(home, 'skills', 'release-notes', 'SKILL.md'), 'edited locally')

      const quick = await manager.reconcile()
      expect(quick.current).toEqual(['release-notes'])
      expect(quick.errors).toEqual([])

      const verified = await manager.reconcile({ verify: true })
      expect(verified.errors).toMatchObject([{ slug: 'release-notes' }])
      expect(verified.current).toEqual([])

      vi.setSystemTime(new Date('2026-12-25T01:00:00Z'))
      const daily = await manager.reconcile()
      expect(daily.errors).toMatchObject([{ slug: 'release-notes' }])
    } finally {
      vi.useRealTimers()
    }
  })

  it('compares semantic prerelease versions correctly', () => {
    expect(compareSkillVersions('1.0.0', '1.0.0-rc.2')).toBeGreaterThan(0)
    expect(compareSkillVersions('1.2.0', '1.10.0')).toBeLessThan(0)
    expect(compareSkillVersions('2.0.0-rc.2', '2.0.0-rc.10')).toBeLessThan(0)
    expect(() => compareSkillVersions('1.0.0-01', '1.0.0')).toThrow()
  })
})
