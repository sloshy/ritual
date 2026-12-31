import fs from 'node:fs/promises'
import path from 'node:path'
import { diskFiles, type ListFiles } from '../../src/save/files'

/** Files written straight to disk, for a test of one step outside a save. */
export const directFiles: ListFiles = {
  read: diskFiles.read,
  write: async (filePath, content) => {
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, content)
  },
  remove: async (filePath) => {
    await fs.rm(filePath, { force: true })
  },
  move: async (from, to) => {
    if ((await diskFiles.read(from)) === null) return false
    await fs.rename(from, to)
    return true
  },
}
