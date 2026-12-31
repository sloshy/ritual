import { describe, test, expect, beforeEach, afterEach, spyOn } from 'bun:test'
import { directFiles } from '../helpers/direct-files'
import fs from 'node:fs/promises'
import path from 'node:path'
import { isSameFile } from '../../src/util/same-file'
import {
  moveListFileAndSidecars,
  LIST_SIDECAR_KINDS,
  listSidecarPath,
  moveListSidecars,
  renameListThroughTemp,
  type KindedSidecarMove,
} from '../../src/list/list-sidecars'
import { createWorkspace, removeWorkspace } from '../helpers/workspace'

let testDir: string

const exists = (p: string): Promise<boolean> => Bun.file(p).exists()

beforeEach(async () => {
  testDir = await createWorkspace({ dirs: [], config: false })
})

afterEach(async () => {
  await removeWorkspace(testDir)
})

/** A list file with every sidecar beside it. */
async function seedList(base: string): Promise<string> {
  const mdPath = path.join(testDir, `${base}.md`)
  await fs.writeFile(mdPath, `# ${base}\n`)
  await fs.writeFile(`${mdPath}.sha256`, 'deadbeef\n')
  await fs.writeFile(path.join(testDir, `${base}.changes.md`), '# Changelog\n')
  await fs.writeFile(path.join(testDir, `${base}.primer.md`), '# Primer\n')
  await fs.writeFile(path.join(testDir, `${base}.art.json`), '{\n  "1": { "file": "a.jpg" }\n}\n')
  await fs.writeFile(path.join(testDir, `${base}.categories.json`), '{"order":[],"cards":{}}\n')
  await fs.writeFile(path.join(testDir, `${base}.categories.json.sha256`), 'cafebabe\n')
  return mdPath
}

describe('isSameFile', () => {
  test('is true for two spellings of one path', async () => {
    const mdPath = await seedList('Burn')
    expect(await isSameFile(mdPath, path.join(testDir, '.', 'Burn.md'))).toBe(true)
  })

  test('is false for two distinct files', async () => {
    const a = await seedList('Burn')
    const b = await seedList('Elves')
    expect(await isSameFile(a, b)).toBe(false)
  })

  test('is false when either path is missing', async () => {
    const mdPath = await seedList('Burn')
    expect(await isSameFile(mdPath, path.join(testDir, 'Nope.md'))).toBe(false)
    expect(await isSameFile(path.join(testDir, 'Nope.md'), mdPath)).toBe(false)
  })
})

describe('moveListFileAndSidecars', () => {
  test('moves every sidecar and reports which kinds existed', async () => {
    const from = await seedList('burn')
    await fs.rm(path.join(testDir, 'burn.primer.md'))
    const to = path.join(testDir, 'Legacy Burn.md')

    expect(await moveListFileAndSidecars(from, to)).toEqual([
      'hash',
      'changelog',
      'art',
      'categories',
      'categoriesHash',
    ])
    expect(await exists(to)).toBe(true)
    expect(await exists(`${to}.sha256`)).toBe(true)
    expect(await exists(path.join(testDir, 'Legacy Burn.changes.md'))).toBe(true)
    expect(await exists(path.join(testDir, 'Legacy Burn.art.json'))).toBe(true)
    expect(await exists(path.join(testDir, 'Legacy Burn.categories.json'))).toBe(true)
    expect(await exists(path.join(testDir, 'Legacy Burn.categories.json.sha256'))).toBe(true)
    expect(await exists(from)).toBe(false)
  })
})

describe('moveListSidecars', () => {
  test('moves the categories sidecar WITH its hash — unlike the list file’s own', async () => {
    const from = await seedList('burn')
    const to = path.join(testDir, 'Legacy Burn.md')

    const moves = await moveListSidecars(directFiles, from, to)
    const moved = moves.map((move) => path.basename(move.to)).sort()
    expect(moved).toContain('Legacy Burn.categories.json')
    // A rename never rewrites the sidecar, so its hash stays valid and travels.
    expect(moved).toContain('Legacy Burn.categories.json.sha256')
    // The list file's own hash is the rewriting caller's business, not this one's.
    expect(moved).not.toContain('burn.md.sha256')
    expect(await exists(path.join(testDir, 'burn.categories.json'))).toBe(false)
    // Exactly the table's kinds minus the list file's own hash, so a new kind is
    // moved without anyone remembering to add it here.
    expect(new Set(moves.map((move) => move.from))).toEqual(
      new Set(
        LIST_SIDECAR_KINDS.filter((kind) => kind !== 'hash').map((kind) =>
          listSidecarPath[kind](from),
        ),
      ),
    )
  })
})

describe('renameListThroughTemp', () => {
  test('lands the file and its sidecars at the destination, tagged by kind', async () => {
    const from = await seedList('burn')
    const to = path.join(testDir, 'Burn Redux.md')

    const moves = await renameListThroughTemp(from, to)

    expect(moves.map((m: KindedSidecarMove) => m.kind).sort()).toEqual([
      'art',
      'categories',
      'categoriesHash',
      'changelog',
      'hash',
      'primer',
    ])
    // Reported in the caller's terms — the temp name never leaks out.
    for (const move of moves) {
      expect(move.from).toStartWith(path.join(testDir, 'burn'))
      expect(move.to).toStartWith(path.join(testDir, 'Burn Redux'))
    }
    expect(await exists(to)).toBe(true)
    expect(await exists(path.join(testDir, 'Burn Redux.changes.md'))).toBe(true)
    expect(await exists(path.join(testDir, 'Burn Redux.art.json'))).toBe(true)
    expect((await fs.readdir(testDir)).filter((f) => f.startsWith('.ritual-rename'))).toEqual([])
  })

  test('rolls every piece back when the first leg fails part-way', async () => {
    const from = await seedList('burn')
    const before = (await fs.readdir(testDir)).sort()
    const { rename } = fs
    const locked = spyOn(fs, 'rename').mockImplementation(async (source, target) => {
      if (String(source).endsWith('burn.art.json')) throw new Error('locked')
      await rename(source, target)
    })
    try {
      await expect(renameListThroughTemp(from, path.join(testDir, 'BURN.md'))).rejects.toThrow()
    } finally {
      locked.mockRestore()
    }
    expect((await fs.readdir(testDir)).sort()).toEqual(before)
  })

  test('rolls every piece back when the second leg fails part-way', async () => {
    const from = await seedList('burn')
    const to = path.join(testDir, 'Burn Redux.md')
    // A directory sitting where the changelog wants to land: the second leg
    // moves the hash, then fails on the changelog, leaving the `.md` parked
    // under the temporary name — the partial state the rollback exists for.
    await fs.mkdir(path.join(testDir, 'Burn Redux.changes.md'))

    let thrown: unknown
    try {
      await renameListThroughTemp(from, to)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(Error)

    // Nothing stranded: the list and every sidecar are back where they started,
    // and no `.ritual-rename-*` file is left holding the `&N` changelog.
    expect(await exists(from)).toBe(true)
    expect(await exists(`${from}.sha256`)).toBe(true)
    expect(await exists(path.join(testDir, 'burn.changes.md'))).toBe(true)
    expect(await exists(path.join(testDir, 'burn.primer.md'))).toBe(true)
    expect(await exists(path.join(testDir, 'burn.art.json'))).toBe(true)
    expect(await exists(path.join(testDir, 'burn.categories.json'))).toBe(true)
    expect(await exists(path.join(testDir, 'burn.categories.json.sha256'))).toBe(true)
    expect((await fs.readdir(testDir)).filter((f) => f.startsWith('.ritual-rename'))).toEqual([])
  })
})
