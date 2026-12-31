import path from 'node:path'
import { writeFileWithHash } from '../changes/content-hash'
import { t } from '../i18n/t'
import { listFileName } from './list-file-name'
import { listNameCollision, unusableFileNameMessage } from './list-lifecycle'
import type { ListType } from './list-type'
import { dirForType } from './resolve-list'
import { ExitCode, messageCommandError } from '../util/errors'
import { titleHeading } from './heading'
import { fileExistsExactly } from '../util/fs'
import type { ListFiles } from '../save/files'

/** A list a write goes to, and the line saying whether that creates it. */
export type EnsuredList = { filePath: string; notice: string }

/**
 * Ensure the list named `name` of `type` exists in a save's files, creating it
 * with `initialContent` when missing. Throws when the name has no usable filename
 * characters; callers that take a name from the user validate it first.
 *
 * A name that folds onto a *different* existing list (e.g. `atraxa binder`
 * against `Atraxa Binder.md`) is refused with the same usage error `ritual new`
 * gives, rather than creating a second, unreachable twin. The byte-identical
 * path is not a collision: that is the "use the existing file" case.
 */
async function ensureNamedListFile(
  files: ListFiles,
  type: ListType,
  name: string,
  initialContent: string,
): Promise<EnsuredList> {
  const fileName = listFileName(name)
  if (fileName === null) {
    throw messageCommandError('usage_error', ExitCode.UsageError, unusableFileNameMessage(name))
  }
  const filePath = path.join(dirForType(type), fileName)
  if (!(await fileExistsExactly(filePath))) {
    const collision = await listNameCollision(type, name)
    // Mirrors `lifecycleErrorToCommandError` in src/cli/action.ts, which this
    // domain module must not import: a collision is a usage error (exit 2).
    if (collision) throw messageCommandError('usage_error', ExitCode.UsageError, collision.message)
  }
  const label = t('cli.edit.listNoun', { type })
  if ((await files.read(filePath)) !== null) {
    return { filePath, notice: t('cli.session.usingFile', { label, file: fileName }) }
  }
  await writeFileWithHash(files, filePath, initialContent)
  return { filePath, notice: t('cli.session.createdFile', { label, file: fileName }) }
}

/**
 * Ensure a collection file exists for `collectionName`, creating it with a
 * markdown heading when missing.
 */
export async function ensureCollectionFile(
  files: ListFiles,
  collectionName: string,
): Promise<EnsuredList> {
  return ensureNamedListFile(
    files,
    'collection',
    collectionName,
    `${titleHeading(collectionName)}\n\n`,
  )
}

/** Ensure a wanted-list file exists for `name`, creating it with a markdown heading when missing. */
export async function ensureWantedListFile(files: ListFiles, name: string): Promise<EnsuredList> {
  return ensureNamedListFile(files, 'wanted', name, `${titleHeading(name)}\n\n`)
}
