import { describe, expect, test } from 'bun:test'
import { Glob } from 'bun'
import fs from 'node:fs/promises'
import path from 'node:path'

/**
 * List files and their companions are written only inside a save
 * (`src/save/draft.ts`), which is what makes a write all or nothing. A module
 * that writes files any other way says here what it writes instead.
 */
const WRITES_OTHER_FILES: Readonly<Record<string, string>> = {
  'src/list/list-sidecars.ts': 'a case-only rename, which moves the files through a temporary name',
  'src/commands/detect-changes.ts': 'the temporary copies git diffs',
  'src/commands/export-wizard.ts': 'the export the user asked for',
  'src/commands/init-site.ts': 'generated site files',
  'src/commands/admin.ts': 'the built admin site',
  'src/admin/api/build-site.ts': "the site build's temporary folder",
  'src/collection-sync/csv.ts': 'the CSV handed to the user for upload',
}

const LIST_CODE = [
  'src/admin/api',
  'src/changes',
  'src/collection-sync',
  'src/commands',
  'src/deck-sync',
  'src/importers',
  'src/list',
]

const DIRECT_WRITE =
  /\bwriteFileAtomic\(|\bBun\.write\(|\bfs(?:Promises)?\.(?:writeFile|appendFile|rename|unlink|rm|copyFile|cp|truncate)\(/

const ROOT = path.join(import.meta.dir, '../..')

describe('list files are written only by a save', () => {
  test('no list-handling module writes files directly', async () => {
    const found = new Set<string>()
    for (const directory of LIST_CODE) {
      for await (const file of new Glob(`${directory}/**/*.{ts,tsx}`).scan(ROOT)) {
        const source = await fs.readFile(path.join(ROOT, file), 'utf-8')
        if (DIRECT_WRITE.test(source)) found.add(file.replaceAll('\\', '/'))
      }
    }
    // Both ways: an entry whose module stopped writing is out of date.
    expect([...found].sort()).toEqual(Object.keys(WRITES_OTHER_FILES).sort())
  })
})
