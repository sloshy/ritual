import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import prompts from 'prompts'
import { handleExit, type EditorState } from '../../src/commands/history'
import { captureConsole } from '../helpers/capture'
import { bindWorkspace, type BoundWorkspace } from '../helpers/workspace'
import { stubTty } from '../test-utils'

/** Saving from the interactive `ritual history` editor. */

stubTty({ stdin: true })

let ws: BoundWorkspace
let changes: string

beforeEach(async () => {
  ws = await bindWorkspace()
  changes = path.join(ws.dir, 'decks', 'burn.changes.md')
})

afterEach(async () => {
  await ws.dispose()
})

/** Exit an editor holding an unsaved edit, choosing to save it. */
async function saveOver(original: string | null): Promise<boolean> {
  const state: EditorState = {
    header: '# Edited',
    sets: [],
    originalSerialized: 'before',
    undoStack: [],
  }
  prompts.inject(['save'])
  const { result } = await captureConsole(['log', 'error'], () =>
    handleExit(state, changes, original),
  )
  return result
}

test('a list without a history yet gets one', async () => {
  expect(await saveOver(null)).toBe(true)
  expect(await fs.readFile(changes, 'utf-8')).toContain('# Edited')
})

test('a history that changed meanwhile is kept, and the editor stays open', async () => {
  await fs.writeFile(changes, '# Newer\n')
  expect(await saveOver('# Older\n')).toBe(false)
  expect(await fs.readFile(changes, 'utf-8')).toBe('# Newer\n')
})
