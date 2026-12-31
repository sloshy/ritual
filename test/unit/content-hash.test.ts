import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  classifySidecar,
  classifySidecarWithHash,
  computeHash,
  hashPath,
  isHashCurrent,
  isRitualClean,
  loadHash,
  saveHash,
  writeFileWithHash,
  appendFileWithHash,
} from '../../src/changes/content-hash'
import { diskFiles } from '../../src/save/files'
import { directFiles } from '../helpers/direct-files'

const tmpDir = path.join(import.meta.dir, '..', 'temp', 'content-hash-test')

beforeEach(async () => {
  await fs.mkdir(tmpDir, { recursive: true })
})

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true })
})

describe('computeHash', () => {
  it('returns a 64-char hex string', () => {
    const hash = computeHash('hello world')
    expect(hash).toHaveLength(64)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('reads CRLF line endings as LF and leaves an LF file’s digest as it always was', () => {
    const lf = '# Deck\n- Sol Ring &1\n'
    // Every sidecar on disk is a plain SHA-256 of LF bytes; it must keep matching.
    const lfDigest = createHash('sha256').update(lf).digest('hex')
    expect(computeHash(lf)).toBe(lfDigest)
    expect(computeHash(lf.replaceAll('\n', '\r\n'))).toBe(lfDigest)
    expect(computeHash('# Deck\r\n- Sol Ring &1\n')).toBe(lfDigest)
  })

  it('treats a carriage return anywhere else as content', () => {
    expect(computeHash('# Deck\r- Sol Ring &1\r')).not.toBe(computeHash('# Deck\n- Sol Ring &1\n'))
    expect(computeHash('a\rb\n')).not.toBe(computeHash('ab\n'))
  })
})

describe('hashPath', () => {
  it('appends .sha256 to the file path', () => {
    expect(hashPath('/foo/bar.md')).toBe('/foo/bar.md.sha256')
  })
})

describe('classifySidecar', () => {
  const content = '# Deck\n- Sol Ring &1\n'

  it('is clean when the stored hash matches the content', () => {
    expect(classifySidecar(content, computeHash(content))).toBe('clean')
  })

  it('is diverged when a sidecar exists but does not match (an unrecorded edit)', () => {
    expect(classifySidecar(content, computeHash('# Deck\n'))).toBe('diverged')
  })

  it('is missing when there is no sidecar at all', () => {
    expect(classifySidecar(content, null)).toBe('missing')
  })
})

describe('classifySidecarWithHash', () => {
  const content = '# Deck\n- Sol Ring &1\n'

  it('returns the digest alongside the state, so a stamp writes what it classified', () => {
    expect(classifySidecarWithHash(content, computeHash('# Deck\n'))).toEqual({
      state: 'diverged',
      hash: computeHash(content),
    })
  })

  it('still computes the digest when there is no sidecar to compare against', () => {
    expect(classifySidecarWithHash(content, null)).toEqual({
      state: 'missing',
      hash: computeHash(content),
    })
  })
})

describe('isHashCurrent', () => {
  it('a hash 1.0.0 took over a byte order mark still matches', () => {
    const old = new Bun.CryptoHasher('sha256').update('\uFEFF# List\n').digest('hex')
    expect(isHashCurrent('# List\n', old)).toBe(true)
    expect(isHashCurrent('# Other\n', old)).toBe(false)
  })

  // The three-state matrix is pinned by classifySidecar above; this only pins
  // that isHashCurrent means "clean".
  it('is true exactly when the sidecar classifies as clean', () => {
    const content = '# Deck\n- Sol Ring\n'
    expect(isHashCurrent(content, computeHash(content))).toBe(true)
    expect(isHashCurrent(content, computeHash('other'))).toBe(false)
    expect(isHashCurrent(content, null)).toBe(false)
  })
})

describe('saveHash / loadHash', () => {
  it('round-trips a hash through the sidecar file', async () => {
    const filePath = path.join(tmpDir, 'test.md')
    const hash = computeHash('some content')

    await saveHash(directFiles, filePath, hash)
    const loaded = await loadHash(diskFiles, filePath)

    expect(loaded).toBe(hash)
  })

  it('returns null when sidecar does not exist', async () => {
    const filePath = path.join(tmpDir, 'nonexistent.md')
    const loaded = await loadHash(diskFiles, filePath)
    expect(loaded).toBeNull()
  })
})

describe('isRitualClean', () => {
  it('is true when the sidecar matches the content', async () => {
    const filePath = path.join(tmpDir, 'clean.md')
    const content = '# Deck\n- Sol Ring &1\n'
    await writeFileWithHash(directFiles, filePath, content)

    expect(await isRitualClean(diskFiles, filePath, content)).toBe(true)
  })

  it('is false when the sidecar is stale (hand edit after a Ritual write)', async () => {
    const filePath = path.join(tmpDir, 'stale.md')
    await writeFileWithHash(directFiles, filePath, '# Deck\n- Sol Ring &1\n')

    expect(await isRitualClean(diskFiles, filePath, '# Deck\n- Sol Ring &1\n- Time Walk\n')).toBe(
      false,
    )
  })

  it('is false when no sidecar exists', async () => {
    const filePath = path.join(tmpDir, 'unstamped.md')
    expect(await isRitualClean(diskFiles, filePath, 'anything')).toBe(false)
  })

  it('is true for a file Ritual wrote that git checked out with CRLF, its sidecar too', async () => {
    const filePath = path.join(tmpDir, 'autocrlf.md')
    const content = '# Deck\n- Sol Ring &1\n'
    await fs.writeFile(filePath, content.replaceAll('\n', '\r\n'))
    // The `.sha256` is text as well, so the checkout gives it a CRLF ending.
    await fs.writeFile(hashPath(filePath), `${computeHash(content)}\r\n`)

    expect(await isRitualClean(diskFiles, filePath, await fs.readFile(filePath, 'utf-8'))).toBe(
      true,
    )
  })
})

describe('writeFileWithHash', () => {
  it('writes file content and sidecar hash', async () => {
    const filePath = path.join(tmpDir, 'write-test.md')
    const content = '# Deck\n- Sol Ring\n'

    const hash = await writeFileWithHash(directFiles, filePath, content)

    expect(hash).toBe(computeHash(content))
    expect(await fs.readFile(filePath, 'utf-8')).toBe(content)
    expect(await loadHash(diskFiles, filePath)).toBe(hash)
  })

  it('overwrites existing content and updates hash', async () => {
    const filePath = path.join(tmpDir, 'overwrite.md')

    await writeFileWithHash(directFiles, filePath, 'old content')
    const newHash = await writeFileWithHash(directFiles, filePath, 'new content')

    expect(await fs.readFile(filePath, 'utf-8')).toBe('new content')
    expect(newHash).toBe(computeHash('new content'))
    expect(await loadHash(diskFiles, filePath)).toBe(newHash)
  })
})

describe('appendFileWithHash', () => {
  it('creates file if it does not exist', async () => {
    const filePath = path.join(tmpDir, 'append-new.md')
    const data = '- Lightning Bolt\n'

    const hash = await appendFileWithHash(directFiles, filePath, data)

    expect(await fs.readFile(filePath, 'utf-8')).toBe(data)
    expect(hash).toBe(computeHash(data))
    expect(await loadHash(diskFiles, filePath)).toBe(hash)
  })

  it('appends to existing file and updates hash', async () => {
    const filePath = path.join(tmpDir, 'append-existing.md')
    await fs.writeFile(filePath, '# Collection\n')

    const hash = await appendFileWithHash(directFiles, filePath, '- Card A\n')

    const expected = '# Collection\n- Card A\n'
    expect(await fs.readFile(filePath, 'utf-8')).toBe(expected)
    expect(hash).toBe(computeHash(expected))
    expect(await loadHash(diskFiles, filePath)).toBe(hash)
  })
})
