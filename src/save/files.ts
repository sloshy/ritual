/**
 * How a save reads and writes the files of a list.
 *
 * A save is a chain of steps, and later steps read back what earlier ones wrote:
 * the art sidecar is re-filed after the card lines, a deck's identical lines are
 * combined after both. Every step therefore takes the files it works on as a
 * parameter, so the whole chain can run over a draft (`draft.ts`) that reaches
 * the disk in one commit.
 *
 * Under the persistence fence (`src/changes` imports it), so nothing here may
 * load the message catalog.
 */

import fs from 'node:fs/promises'
import { hasErrorCode } from '../util/errno'

/** The reading half, for steps and callers that write nothing. */
export interface ReadFiles {
  /** The file's text, or `null` when there is no such file. Any other failure throws. */
  read(filePath: string): Promise<string | null>
}

/** Files a save step may also write. */
export interface ListFiles extends ReadFiles {
  write(filePath: string, content: string): Promise<void>
  /** Delete a file; one that is not there is left at that. */
  remove(filePath: string): Promise<void>
}

/** Read a file that must exist, failing as the file system does when it does not. */
export async function readExisting(files: ReadFiles, filePath: string): Promise<string> {
  const content = await files.read(filePath)
  if (content !== null) return content
  // i18n-exempt: Node's own wording of a missing file
  const missing = new Error(`ENOENT: no such file or directory, open '${filePath}'`)
  throw Object.assign(missing, { code: 'ENOENT' })
}

/** `content` without the byte order mark some Windows editors put first: it is no part of a list. */
export function withoutBom(content: string): string {
  return content.startsWith('\uFEFF') ? content.slice(1) : content
}

/** The files as they are on disk. */
export const diskFiles: ReadFiles = {
  read: async (filePath) => {
    try {
      return withoutBom(await fs.readFile(filePath, 'utf-8'))
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT')) return null
      throw error
    }
  },
}
