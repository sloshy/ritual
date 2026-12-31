import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { failCalls } from '../helpers/fail-calls'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setBaseDir } from '../../src/config/base-dir'
import { SaveConflictError } from '../../src/save/conflict'
import { expectUnchanged, saveDraft } from '../../src/save/draft'
import type { ListFiles } from '../../src/save/files'
import { journalPath, parseJournal } from '../../src/save/journal'
import { hasUnfinishedSave, recoverSave } from '../../src/save/recover'
import { bindWorkspace, type BoundWorkspace } from '../helpers/workspace'
import { MemoryLogger, resetLogger, setLogger } from '../test-utils'

let ws: BoundWorkspace
let logger: MemoryLogger
const at = (name: string): string => path.join(ws.dir, name)

beforeEach(async () => {
  ws = await bindWorkspace()
  logger = new MemoryLogger()
  setLogger(logger)
})

afterEach(async () => {
  mock.restore()
  resetLogger()
  await ws.dispose()
})

type Contents = Record<string, string | null>

const OLD: Contents = { 'decks/a.md': 'a old', 'decks/b.md': 'b old', 'decks/new.md': null }
const NEW: Contents = { 'decks/a.md': 'a new', 'decks/b.md': null, 'decks/new.md': 'new' }

async function put(contents: Contents): Promise<void> {
  for (const [name, content] of Object.entries(contents)) {
    if (content === null) await fs.rm(at(name), { force: true })
    else await fs.writeFile(at(name), content)
  }
}

async function onDisk(): Promise<Contents> {
  const read = async (name: string): Promise<string | null> =>
    fs.readFile(at(name), 'utf-8').catch(() => null)
  const contents: Contents = {}
  for (const name of Object.keys(OLD)) contents[name] = await read(name)
  return contents
}

/** Change, delete and create a file in one save. */
async function save(files: ListFiles): Promise<void> {
  for (const [name, content] of Object.entries(NEW)) {
    await files.read(at(name))
    if (content === null) await files.remove(at(name))
    else await files.write(at(name), content)
  }
}

async function leftovers(): Promise<string[]> {
  const names = [...(await fs.readdir(at('decks'))), ...(await fs.readdir(at('.journal')))]
  return names.filter((name) => name !== 'a.md' && name !== 'b.md' && name !== 'new.md')
}

/** How many file-system calls the save makes when nothing fails. */
async function countCalls(): Promise<number> {
  await put(OLD)
  const calls = failCalls(() => false)
  await saveDraft(save)
  mock.restore()
  return calls()
}

describe('a save over a draft', () => {
  test('writes, deletes and creates its files, and leaves nothing else behind', async () => {
    await put(OLD)
    await saveDraft(save)
    expect(await onDisk()).toEqual(NEW)
    expect(await leftovers()).toEqual([])
  })

  test('answers a read with what an earlier step wrote, while the disk is unchanged', async () => {
    await put(OLD)
    await saveDraft(async (files) => {
      await save(files)
      expect(await files.read(at('decks/a.md'))).toBe('a new')
      expect(await files.read(at('decks/b.md'))).toBeNull()
      expect(await onDisk()).toEqual(OLD)
    })
  })

  test('a step that throws leaves the disk as it was', async () => {
    await put(OLD)
    const run = saveDraft(async (files) => {
      await save(files)
      throw new Error('step failed')
    })
    await expect(run).rejects.toThrow('step failed')
    expect(await onDisk()).toEqual(OLD)
  })

  test('refuses when a file it read has changed since, even one it does not write', async () => {
    await put(OLD)
    const run = saveDraft(async (files) => {
      await files.read(at('decks/a.md'))
      await files.write(at('decks/new.md'), 'new')
      await fs.writeFile(at('decks/a.md'), 'edited by hand')
    })
    expect(await run.catch((error: unknown) => error)).toBeInstanceOf(SaveConflictError)
    expect(await onDisk()).toEqual({ ...OLD, 'decks/a.md': 'edited by hand' })
  })

  test('one failing call anywhere leaves every file old, or every file new', async () => {
    const total = await countCalls()
    expect(total).toBeGreaterThan(8)
    for (let failing = 0; failing < total; failing++) {
      await put(OLD)
      failCalls((call) => call === failing)
      const failed = await saveDraft(save).then(
        () => false,
        () => true,
      )
      mock.restore()
      await recoverSave()
      expect([failing, await onDisk()]).toEqual([failing, failed ? OLD : NEW])
      await saveDraft(save)
      expect([failing, await leftovers()]).toEqual([failing, []])
    }
  })

  test('a crash anywhere is all old or all new once the next run recovers', async () => {
    const total = await countCalls()
    const outcomes = new Set<string>()
    for (let failing = 0; failing < total; failing++) {
      await put(OLD)
      failCalls((call) => call >= failing)
      await saveDraft(save).catch(() => undefined)
      mock.restore()
      // The dead process's lock: this process is alive, so take it away by hand.
      await fs.rm(at('.journal/lock'), { force: true })
      const committed = await hasUnfinishedSave()
      await recoverSave()
      const now = await onDisk()
      expect([OLD, NEW]).toContainEqual(now)
      if (committed) expect(now).toEqual(NEW)
      outcomes.add(JSON.stringify(now))
      expect(await hasUnfinishedSave()).toBeFalse()
    }
    expect(outcomes.size).toBe(2)
  })
})

/** Leave a committed save with none of its files in place, as a crash right after the commit does. */
async function interrupt(): Promise<void> {
  await put(OLD)
  let committed = false
  const { rename, rm } = fs
  spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (committed) throw new Error('disk error')
    await rename(from, to)
    if (String(to) === journalPath()) committed = true
  })
  spyOn(fs, 'rm').mockImplementation(async (target, options) => {
    if (committed) throw new Error('disk error')
    await rm(target, options)
  })
  await saveDraft(save)
  mock.restore()
  expect(await onDisk()).toEqual(OLD)
}

describe('an interrupted save', () => {
  test('stands: the caller is told of the delay, and recovery finishes it', async () => {
    await interrupt()
    expect(JSON.stringify(logger.entries)).toContain('some files are not in place yet')
    await recoverSave()
    expect(await onDisk()).toEqual(NEW)
    expect(await leftovers()).toEqual([])
  })

  test('is finished by the next save before that one reads anything', async () => {
    await interrupt()
    await saveDraft(async (files) => {
      expect(await files.read(at('decks/a.md'))).toBe('a new')
    })
  })

  test('recovery that is itself interrupted can be run again', async () => {
    await interrupt()
    for (let failing = 0; await hasUnfinishedSave(); failing++) {
      failCalls((call) => call === failing)
      await recoverSave().catch(() => undefined)
      mock.restore()
    }
    expect(await onDisk()).toEqual(NEW)
  })

  test('does not overwrite a file edited since, and stays unfinished', async () => {
    await interrupt()
    await fs.writeFile(at('decks/a.md'), 'edited')
    const error: unknown = await recoverSave().catch((e: unknown) => e)
    expect(String(error)).toContain('decks/a.md')
    expect(await onDisk()).toEqual({ ...OLD, 'decks/a.md': 'edited' })
    expect(await hasUnfinishedSave()).toBeTrue()
  })

  test.each([
    ['edited', 'edited', 'a new'],
    ['saved', 'a new', 'edited'],
  ] as const)('keeping the %s version backs up the other', async (choice, kept, other) => {
    await interrupt()
    await fs.writeFile(at('decks/a.md'), 'edited')
    await recoverSave(async () => choice)
    expect(await onDisk()).toEqual({ ...NEW, 'decks/a.md': kept })
    const [folder] = await fs.readdir(at('.backups'))
    const [copy] = await fs.readdir(at(`.backups/${folder}/decks`))
    expect(await fs.readFile(at(`.backups/${folder}/decks/${copy}`), 'utf-8')).toBe(other)
  })

  test('an unreadable journal is reported and kept', async () => {
    await fs.mkdir(at('.journal'), { recursive: true })
    await fs.writeFile(journalPath(), '{"version":99}')
    await expect(recoverSave()).rejects.toThrow('commit.json')
    await expect(saveDraft(save)).rejects.toThrow('commit.json')
    expect(await fs.readFile(journalPath(), 'utf-8')).toBe('{"version":99}')
  })
})

describe('a file that can never be replaced', () => {
  function lock(name: string): void {
    const { rename, rm } = fs
    const denied = (): Error => Object.assign(new Error('EPERM: locked'), { code: 'EPERM' })
    spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === at(name)) throw denied()
      await rename(from, to)
    })
    spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      if (String(target) === at(name)) throw denied()
      await rm(target, options)
    })
  }

  test.each(Object.keys(OLD))('fails the save of %s and undoes the rest', async (name) => {
    await put(OLD)
    lock(name)
    const error: unknown = await saveDraft(save).catch((e: unknown) => e)
    expect(String(error)).toContain(name)
    expect(String(error)).toContain('nothing was saved')
    expect(await onDisk()).toEqual(OLD)
    expect(await leftovers()).toEqual([])
    // Nothing is left to block other saves.
    await saveDraft((files) => files.write(at('decks/c.md'), 'c'))
  })

  test('is named, with what to do, when an interrupted save needs it', async () => {
    await interrupt()
    lock('decks/a.md')
    const error: unknown = await recoverSave().catch((e: unknown) => e)
    expect(String(error)).toContain('decks/a.md could not be replaced')
    expect(await hasUnfinishedSave()).toBeTrue()
    mock.restore()
    await recoverSave()
    expect(await onDisk()).toEqual(NEW)
  })
})

describe('an interrupted save that changed under its recovery', () => {
  test('a second file edited while the first is being asked about is asked about too', async () => {
    await interrupt()
    await fs.writeFile(at('decks/a.md'), 'edited a')
    const asked: string[] = []
    await recoverSave(async (file) => {
      asked.push(file)
      if (asked.length === 1) await fs.writeFile(at('decks/b.md'), 'edited b')
      return 'edited'
    })
    expect(asked).toEqual(['decks/a.md', 'decks/b.md'])
    expect(await onDisk()).toEqual({ ...NEW, 'decks/a.md': 'edited a', 'decks/b.md': 'edited b' })
  })

  test('an answer does not cover an edit made after it was asked', async () => {
    await interrupt()
    await fs.writeFile(at('decks/a.md'), 'first edit')
    let asked = 0
    await recoverSave(async () => {
      asked++
      if (asked > 1) return 'edited'
      await fs.writeFile(at('decks/a.md'), 'second edit')
      return 'saved'
    })
    expect(asked).toBe(2)
    expect((await onDisk())['decks/a.md']).toBe('second edit')
  })

  test('waits when the folder it writes to is not there', async () => {
    await interrupt()
    await fs.rename(at('decks'), at('unmounted'))
    await expect(recoverSave()).rejects.toThrow('Bring the folder back')
    await fs.rename(at('unmounted'), at('decks'))
    await recoverSave()
    expect(await onDisk()).toEqual(NEW)
  })

  test('is given up once a folder that is gone is made again', async () => {
    await interrupt()
    await fs.rename(at('decks'), at('elsewhere'))
    await fs.mkdir(at('decks'))
    await recoverSave()
    expect(await hasUnfinishedSave()).toBeFalse()
    expect(await fs.readdir(at('decks'))).toEqual([])
  })

  test('remembers that a deletion was kept when finishing fails after it', async () => {
    await interrupt()
    await fs.rm(at('decks/a.md'))
    const { rename } = fs
    spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === at('decks/new.md')) throw new Error('locked')
      await rename(from, to)
    })
    await recoverSave(async () => 'edited').catch(() => undefined)
    mock.restore()
    expect(await hasUnfinishedSave()).toBeTrue()
    await recoverSave()
    expect(await onDisk()).toEqual({ ...NEW, 'decks/a.md': null })
  })

  test('is given up, touching nothing, when part of its new content is gone', async () => {
    await interrupt()
    const staged = (await fs.readdir(at('decks'))).find((name) => name.startsWith('a.md.'))
    await fs.rm(at(`decks/${staged}`))
    await recoverSave()
    expect(await onDisk()).toEqual(OLD)
    expect(await leftovers()).toEqual([])
    expect(JSON.stringify(logger.entries)).toContain('could not be finished')
    const [folder] = await fs.readdir(at('.backups'))
    const [copy] = await fs.readdir(at(`.backups/${folder}/decks`))
    expect(await fs.readFile(at(`.backups/${folder}/decks/${copy}`), 'utf-8')).toBe('new')
  })

  test.skipIf(process.platform === 'win32')(
    'is finished where the workspace is now, though it was saved through a symlink',
    async () => {
      const real = at('real')
      await fs.mkdir(path.join(real, 'decks'), { recursive: true })
      await fs.symlink(real, at('link'))
      setBaseDir(at('link'))
      await fs.writeFile(at('link/decks/a.md'), 'old')
      const { rename } = fs
      spyOn(fs, 'rename').mockImplementation(async (from, to) => {
        if (String(to).endsWith('a.md')) throw new Error('disk error')
        await rename(from, to)
      })
      const { rm } = fs
      spyOn(fs, 'rm').mockImplementation(async (target, options) => {
        if (String(target) === journalPath()) throw new Error('disk error')
        await rm(target, options)
      })
      await saveDraft((files) => files.write(at('link/decks/a.md'), 'new'))
      mock.restore()
      await fs.rename(real, at('moved'))
      setBaseDir(at('moved'))
      await recoverSave()
      expect(await fs.readFile(at('moved/decks/a.md'), 'utf-8')).toBe('new')
      setBaseDir(ws.dir)
    },
  )
})

test("another workspace's staged files are left alone until they are a day old", async () => {
  await put(OLD)
  const fresh = at('decks/x.md.ritual-save-00000000-11111111')
  const old = at('decks/y.md.ritual-save-00000000-22222222')
  await fs.writeFile(fresh, 'x')
  await fs.writeFile(old, 'y')
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60_000)
  await fs.utimes(old, twoDaysAgo, twoDaysAgo)
  await saveDraft(save)
  expect(await leftovers()).toEqual([path.basename(fresh)])
})

describe('the files a save replaces', () => {
  const posixOnly = test.skipIf(process.platform === 'win32')

  posixOnly('a symlink stays one, and a mode is kept', async () => {
    await fs.writeFile(at('real.md'), 'old', { mode: 0o600 })
    await fs.symlink(at('real.md'), at('decks/link.md'))
    await saveDraft((files) => files.write(at('decks/link.md'), 'new'))
    expect((await fs.lstat(at('decks/link.md'))).isSymbolicLink()).toBeTrue()
    expect(await fs.readFile(at('real.md'), 'utf-8')).toBe('new')
    expect((await fs.stat(at('real.md'))).mode & 0o777).toBe(0o600)
  })

  posixOnly('one that cannot be renamed over is written in place', async () => {
    await put(OLD)
    const { rename } = fs
    spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === at('decks/a.md')) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      await rename(from, to)
    })
    await saveDraft(save)
    expect(await onDisk()).toEqual(NEW)
    expect(await leftovers()).toEqual([])
  })

  posixOnly('one whose copy in place is cut off gets its old content back', async () => {
    await put(OLD)
    const { rename, open } = fs
    spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === at('decks/a.md')) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      await rename(from, to)
    })
    let copies = 0
    spyOn(fs, 'open').mockImplementation(async (file, flags, mode) => {
      const handle = await open(file, flags, mode)
      // Both tries of the save's own copy; the undo's goes through.
      if (String(file) !== at('decks/a.md') || ++copies > 2) return handle
      spyOn(handle, 'writeFile').mockImplementation(async () => {
        await handle.write('a n')
        throw new Error('disk full')
      })
      return handle
    })
    const error: unknown = await saveDraft(save).catch((e: unknown) => e)
    mock.restore()
    expect(String(error)).toContain('nothing was saved')
    expect(await onDisk()).toEqual(OLD)
    expect(copies).toBeGreaterThan(2)
    expect(await hasUnfinishedSave()).toBeFalse()
  })

  posixOnly('one an undone save had deleted keeps its permissions', async () => {
    await fs.writeFile(at('decks/private.md'), 'mine', { mode: 0o600 })
    const { rename } = fs
    spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === at('decks/z.md')) throw new Error('locked')
      await rename(from, to)
    })
    const error: unknown = await saveDraft(async (files) => {
      await files.remove(at('decks/private.md'))
      await files.write(at('decks/z.md'), 'new')
    }).catch((e: unknown) => e)
    mock.restore()
    expect(String(error)).toContain('nothing was saved')
    expect(await fs.readFile(at('decks/private.md'), 'utf-8')).toBe('mine')
    expect((await fs.stat(at('decks/private.md'))).mode & 0o777).toBe(0o600)
  })

  test('one moved keeps its exact bytes', async () => {
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9])
    await fs.writeFile(at('decks/from.txt'), latin1, { mode: 0o600 })
    await saveDraft((files) => files.move(at('decks/from.txt'), at('decks/to.txt')))
    expect(await fs.readFile(at('decks/to.txt'))).toEqual(latin1)
    expect(await Bun.file(at('decks/from.txt')).exists()).toBeFalse()
    if (process.platform !== 'win32') {
      expect((await fs.stat(at('decks/to.txt'))).mode & 0o777).toBe(0o600)
    }
  })

  test('one moved to another spelling of its name is not lost', async () => {
    await fs.writeFile(at('decks/name.md'), 'content')
    await saveDraft((files) => files.move(at('decks/name.md'), at('decks/Name.md')))
    expect(await fs.readdir(at('decks'))).toEqual(['Name.md'])
    expect(await fs.readFile(at('decks/Name.md'), 'utf-8')).toBe('content')
  })

  test('one that is not what the new content was made from fails the save', async () => {
    await put(OLD)
    const write = async (files: ListFiles): Promise<void> => {
      await expectUnchanged(files, at('decks/a.md'), 'an earlier version')
      await files.write(at('decks/a.md'), 'made from it')
    }
    await expect(saveDraft(write)).rejects.toThrow(SaveConflictError)
    expect(await onDisk()).toEqual(OLD)
  })

  test('one that already holds the new content is not rewritten', async () => {
    await put(OLD)
    const before = await fs.stat(at('decks/a.md'))
    await saveDraft((files) => files.write(at('decks/a.md'), 'a old'))
    expect((await fs.stat(at('decks/a.md'))).ino).toBe(before.ino)
  })
})

test('concurrent saves of different files all land', async () => {
  const names = Array.from({ length: 8 }, (_, i) => `decks/${i}.md`)
  await Promise.all(names.map((name) => saveDraft((files) => files.write(at(name), name))))
  for (const name of names) expect(await fs.readFile(at(name), 'utf-8')).toBe(name)
})

test.each(['[]', '{"version":1,"entries":[{"target":"a"}]}', 'torn {'])(
  'a journal reading %s is refused',
  (content) => {
    expect(parseJournal(content)).toBeNull()
  },
)
