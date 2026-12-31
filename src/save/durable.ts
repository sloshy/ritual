/** Writes that are on the disk, not only in the system's cache, once they return. */

import fs from 'node:fs/promises'

/** Write a new file and flush it. */
export async function writeDurably(
  filePath: string,
  content: string | Uint8Array,
  mode?: number,
): Promise<void> {
  const file = await fs.open(filePath, 'w', mode)
  try {
    await file.writeFile(content)
    // The umask filters the mode `open` was given; a replaced file's is kept exactly.
    if (mode !== undefined) await file.chmod(mode)
    await file.sync()
  } finally {
    await file.close()
  }
}

/** Flush a folder's entries, so the renames in it survive a power loss. */
export async function syncDirectory(directory: string): Promise<void> {
  // Windows cannot open a folder to flush it, and some file systems refuse to:
  // the rename has happened either way.
  try {
    const handle = await fs.open(directory, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch {
    return
  }
}
