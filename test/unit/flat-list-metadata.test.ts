import { describe, test, expect, beforeEach, afterEach } from 'bun:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  applyDescriptionPatch,
  applyFlatListMetadata,
  applyImagePatch,
  applyLabelsPatch,
  FLAT_LIST_METADATA_KEYS,
} from '../../src/list/flat-list-metadata'
import { readFrontMatterMapping } from '../../src/list/front-matter-write'
import { readListImageFile, writeListImage } from '../../src/list/list-image-file'
import { createWorkspace, removeWorkspace } from '../helpers/workspace'
import { keyedMessage } from '../helpers/api-message'
import { isSyncMessage } from '../../src/sync/message'
import { diskFiles } from '../../src/save/files'
import { directFiles } from '../helpers/direct-files'

/**
 * The flat-list metadata writer is front-matter only: card lines, `&N` ids and
 * every hand-authored key must survive a write of a neighbouring key untouched,
 * and an unreadable block must refuse the write rather than clobber it.
 */

let testDir: string
let listPath: string

const BODY = ['- Sol Ring (LEA:270) &1', '- Lightning Bolt (LEA:161) &2', ''].join('\n')

/** Write a list file with `frontMatter` (raw block text) above the shared body. */
async function writeList(frontMatter?: string): Promise<void> {
  const block = frontMatter === undefined ? '' : `---\n${frontMatter}---\n\n`
  await fs.writeFile(listPath, `${block}# Binder\n\n${BODY}`)
}

/** The list file's front-matter mapping after a write. */
async function readMapping(): Promise<Record<string, unknown>> {
  const parsed = readFrontMatterMapping(await fs.readFile(listPath, 'utf-8'))
  if (!parsed.ok) throw new Error(`front matter unreadable: ${parsed.reason}`)
  return parsed.data
}

beforeEach(async () => {
  testDir = await createWorkspace({ dirs: [], config: false })
  listPath = path.join(testDir, 'Binder.md')
})

afterEach(async () => {
  await removeWorkspace(testDir)
})

describe('FLAT_LIST_METADATA_KEYS', () => {
  test('a wanted list carries the description and cover image, a collection labels too', () => {
    expect(FLAT_LIST_METADATA_KEYS.wanted).toEqual(['description', 'image'])
    expect(FLAT_LIST_METADATA_KEYS.collection).toEqual(['description', 'labels', 'image'])
  })
})

describe('applyImagePatch', () => {
  test('writes the canonical single-key mapping and clears on null', () => {
    expect(applyImagePatch({}, { card: 4 })).toEqual({ image: { card: 4 } })
    expect(applyImagePatch({ image: { card: 4 }, labels: ['sale'] }, null)).toEqual({
      labels: ['sale'],
    })
  })

  test('never mutates the mapping it was given', () => {
    const data = { image: { card: 4 } }
    applyImagePatch(data, null)
    expect(data).toEqual({ image: { card: 4 } })
  })
})

describe('applyDescriptionPatch', () => {
  test('writes the text and clears the key on null', () => {
    expect(applyDescriptionPatch({}, 'Cards I want')).toEqual({ description: 'Cards I want' })
    expect(applyDescriptionPatch({ description: 'old', labels: ['sale'] }, null)).toEqual({
      labels: ['sale'],
    })
  })
})

describe('applyFlatListMetadata', () => {
  test('writes a description and leaves the card lines byte-identical', async () => {
    await writeList()
    await applyFlatListMetadata(directFiles, listPath, { description: 'Everything I own.' })
    expect(await fs.readFile(listPath, 'utf-8')).toContain(BODY)
    expect(await readMapping()).toEqual({ description: 'Everything I own.' })
  })

  test('a description write leaves labels and image alone, and null clears only it', async () => {
    await writeList('labels:\n  - sale\nimage:\n  card: 2\n')
    await applyFlatListMetadata(directFiles, listPath, { description: 'My binder' })
    expect(await readMapping()).toEqual({
      labels: ['sale'],
      image: { card: 2 },
      description: 'My binder',
    })
    await applyFlatListMetadata(directFiles, listPath, { description: null })
    expect(await readMapping()).toEqual({ labels: ['sale'], image: { card: 2 } })
  })

  test('writes an image and leaves the card lines byte-identical', async () => {
    await writeList()
    const write = await applyFlatListMetadata(directFiles, listPath, {
      image: { file: 'alters/x.png' },
    })
    expect(typeof write).not.toBe('string')
    const content = await fs.readFile(listPath, 'utf-8')
    expect(content).toContain(BODY)
    expect(await readMapping()).toEqual({ image: { file: 'alters/x.png' } })
  })

  test('clears the key on null without disturbing the other keys', async () => {
    await writeList('labels:\n  - sale\nimage:\n  card: 2\n')
    await applyFlatListMetadata(directFiles, listPath, { image: null })
    expect(await readMapping()).toEqual({ labels: ['sale'] })
  })

  test('applies labels and image in one patch, each by its own rule', async () => {
    await writeList()
    await applyFlatListMetadata(directFiles, listPath, { labels: ['sale'], image: { card: 1 } })
    expect(await readMapping()).toEqual({ labels: ['sale'], image: { card: 1 } })
    await applyFlatListMetadata(directFiles, listPath, { labels: [], image: { card: 2 } })
    expect(await readMapping()).toEqual({ image: { card: 2 } })
  })

  test('a hand-authored unknown key round-trips through an image write', async () => {
    await writeList('binderOwner: Ryan\n')
    await applyFlatListMetadata(directFiles, listPath, { image: { url: 'https://e.com/a.png' } })
    expect(await readMapping()).toEqual({
      binderOwner: 'Ryan',
      image: { url: 'https://e.com/a.png' },
    })
  })

  test('refuses the write when the block is not valid YAML, in its own words', async () => {
    await writeList('labels: [sale\n')
    const before = await fs.readFile(listPath, 'utf-8')
    const metadata = await applyFlatListMetadata(directFiles, listPath, {
      description: 'never written',
    })
    const cover = await writeListImage(directFiles, listPath, { card: 1 })
    if (!isSyncMessage(metadata) || !isSyncMessage(cover)) throw new Error('expected refusals')
    expect(keyedMessage(metadata)).toBe(
      "The file's front matter could not be read as YAML, so a metadata write would overwrite it. Fix the block by hand first.",
    )
    expect(keyedMessage(cover)).toBe(
      "The file's front matter could not be read as YAML, so a list image write would overwrite it. Fix the block by hand first.",
    )
    expect(await fs.readFile(listPath, 'utf-8')).toBe(before)
  })

  test('refuses the write when the block is not a readable mapping', async () => {
    await writeList('- just\n- a list\n')
    const before = await fs.readFile(listPath, 'utf-8')
    const result = await applyFlatListMetadata(directFiles, listPath, { image: { card: 1 } })
    if (!isSyncMessage(result)) throw new Error('expected a refusal')
    expect(keyedMessage(result)).toBe(
      "The file's front matter is not a key/value mapping, so a metadata write would overwrite it. Fix the block by hand first.",
    )
    expect(await fs.readFile(listPath, 'utf-8')).toBe(before)
  })
})

describe('readListImageFile and writeListImage', () => {
  test('round-trip a cover through the file', async () => {
    await writeList()
    const written = await writeListImage(directFiles, listPath, { card: 2 })
    expect(isSyncMessage(written)).toBe(false)
    expect(await readListImageFile(diskFiles, listPath)).toEqual({ image: { card: 2 } })
    await writeListImage(directFiles, listPath, null)
    expect(await readListImageFile(diskFiles, listPath)).toEqual({})
  })

  test('a missing file reads as no cover with an advisory rather than throwing', async () => {
    const read = await readListImageFile(diskFiles, path.join(testDir, 'nope.md'))
    expect(read.image).toBeUndefined()
    expect(read.advisory && keyedMessage(read.advisory)).toContain('could not be read')
  })

  test('an unusable value reads as an advisory, matching readListImage', async () => {
    await writeList('image: alters/x.png\n')
    const read = await readListImageFile(diskFiles, listPath)
    expect(read.image).toBeUndefined()
    // The literal, not the delegate's own return: asserting the two match would
    // track a wording bug in lockstep. Delegation is what the neighbouring
    // `readListImage` unit tests pin.
    expect(read.advisory && keyedMessage(read.advisory)).toContain('must be a mapping')
  })

  test('refuses to write over a block it cannot read', async () => {
    await writeList('- just\n- a list\n')
    const before = await fs.readFile(listPath, 'utf-8')
    const refused = await writeListImage(directFiles, listPath, { card: 1 })
    if (!isSyncMessage(refused)) throw new Error('expected a refusal')
    expect(keyedMessage(refused)).toBe(
      "The file's front matter is not a key/value mapping, so a list image write would overwrite it. Fix the block by hand first.",
    )
    expect(await fs.readFile(listPath, 'utf-8')).toBe(before)
  })
})

describe('applyLabelsPatch', () => {
  test('is unchanged by the image work', () => {
    expect(applyLabelsPatch({}, ['sale'])).toEqual({ labels: ['sale'] })
    expect(applyLabelsPatch({ labels: ['sale'] }, [])).toEqual({})
  })
})
