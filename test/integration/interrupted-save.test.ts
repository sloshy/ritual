import { describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { withWorkspace, writeDeckFile } from '../helpers/workspace'
import { repoRoot, runCli } from './helpers/cli'

/** Save over the deck in a process that dies the moment the save is committed. */
async function crashWhileSaving(dir: string, deck: string, content: string): Promise<void> {
  const script = `
    import fs from 'node:fs/promises'
    import { setBaseDir } from ${JSON.stringify(path.join(repoRoot, 'src/config/base-dir'))}
    import { saveDraft } from ${JSON.stringify(path.join(repoRoot, 'src/save/draft'))}
    setBaseDir(${JSON.stringify(dir)})
    const { rename } = fs
    fs.rename = async (from, to) => {
      await rename(from, to)
      if (to.endsWith('commit.json')) process.kill(process.pid, 'SIGKILL')
    }
    await saveDraft((files) => files.write(${JSON.stringify(deck)}, ${JSON.stringify(content)}))
  `
  // Beside the workspace's lists: `bun -e` would resolve imports from the cwd.
  const file = path.join(dir, 'crash.ts')
  await fs.writeFile(file, script)
  const child = Bun.spawn([process.execPath, file], { stdout: 'ignore', stderr: 'ignore' })
  expect(await child.exited).not.toBe(0)
}

async function withInterruptedSave(
  run: (dir: string, deck: string, saved: string) => Promise<void>,
): Promise<void> {
  await withWorkspace(async (dir) => {
    await writeDeckFile(dir, 'burn', {
      name: 'Burn',
      cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
    })
    const deck = path.join(dir, 'decks', 'burn.md')
    const before = await fs.readFile(deck, 'utf-8')
    const saved = before.replace('1 Sol Ring', '4 Sol Ring')
    await crashWhileSaving(dir, deck, saved)
    expect(await fs.readFile(deck, 'utf-8')).toBe(before)
    await run(dir, deck, saved)
  })
}

describe('a save whose process was killed', () => {
  test('is finished by the next command, once', async () => {
    await withInterruptedSave(async (dir, deck, saved) => {
      const first = await runCli(['lists'], dir)
      expect(first.exitCode).toBe(0)
      expect(first.stderr).toContain('Finished a save that was cut off')
      expect(await fs.readFile(deck, 'utf-8')).toBe(saved)
      expect((await runCli(['lists'], dir)).stderr).not.toContain('cut off')
    })
  })

  test.each(['detect-changes --verify', 'migrate --check', 'remove-card burn Opt --dry-run'])(
    'stops a command that promises to write nothing: %s',
    async (command) => {
      await withInterruptedSave(async (dir, deck, saved) => {
        const run = await runCli(command.split(' '), dir)
        expect(run.exitCode).not.toBe(0)
        expect(run.stderr).toContain('ritual lists')
        expect(await fs.readFile(deck, 'utf-8')).not.toBe(saved)
      })
    },
  )

  test('does not stop a command that must work in any workspace', async () => {
    await withInterruptedSave(async (dir, deck, saved) => {
      expect((await runCli(['config', 'list'], dir)).exitCode).toBe(0)
      expect(await fs.readFile(deck, 'utf-8')).not.toBe(saved)
    })
  })

  test('stops a command that cannot ask about a file edited since', async () => {
    await withInterruptedSave(async (dir, deck) => {
      await fs.appendFile(deck, '\n')
      const edited = await fs.readFile(deck, 'utf-8')
      const run = await runCli(['lists'], dir)
      expect(run.exitCode).not.toBe(0)
      expect(run.stderr).toContain('burn.md')
      expect(await fs.readFile(deck, 'utf-8')).toBe(edited)
    })
  })
})
