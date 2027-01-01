import { describe, test, expect } from 'bun:test'
import {
  commitFiles,
  gitFailureReason,
  isGitRepo,
  shouldAutoCommit,
  shouldAutoPush,
  suppressAutoCommit,
} from '../../src/admin/git'
import { getDefaultRitualConfig } from '../../src/config/ritual-config'
import type { RitualConfig } from '../../src/config/ritual-config'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createWorkspace, initGitRepo, removeWorkspace } from '../helpers/workspace'

/** The commit/push gate values observed at one point in time. */
type GateSnapshot = { commit: boolean; push: boolean }

/** A config with every admin git key enabled, so only the suppression flag can gate. */
function allGitKeysEnabled(): RitualConfig {
  const base = getDefaultRitualConfig()
  return {
    ...base,
    admin: { ...base.admin, gitEnabled: true, gitAutoCommit: true, gitAutoPush: true },
  }
}

describe('admin git', () => {
  test('isGitRepo returns true for a directory inside a git repo', () => {
    const projectRoot = path.join(import.meta.dir, '../..')
    expect(isGitRepo(projectRoot)).toBe(true)
  })

  test('isGitRepo returns false for a non-git directory', async () => {
    const tmpDir = await createWorkspace({ dirs: [], config: false })
    try {
      expect(isGitRepo(tmpDir)).toBe(false)
    } finally {
      await removeWorkspace(tmpDir)
    }
  })

  test('shouldAutoCommit requires both gitEnabled and gitAutoCommit in a repo', () => {
    const projectRoot = path.join(import.meta.dir, '../..')
    const base = getDefaultRitualConfig()

    const cases: Array<{ gitEnabled: boolean; gitAutoCommit: boolean; expected: boolean }> = [
      { gitEnabled: true, gitAutoCommit: true, expected: true },
      { gitEnabled: false, gitAutoCommit: true, expected: false },
      { gitEnabled: true, gitAutoCommit: false, expected: false },
      { gitEnabled: false, gitAutoCommit: false, expected: false },
    ]

    for (const { gitEnabled, gitAutoCommit, expected } of cases) {
      const config: RitualConfig = { ...base, admin: { ...base.admin, gitEnabled, gitAutoCommit } }
      expect(shouldAutoCommit(config, projectRoot)).toBe(expected)
    }
  })

  test('suppressAutoCommit disables both gates inside the wrapped call and restores them after', async () => {
    const projectRoot = path.join(import.meta.dir, '../..')
    const config = allGitKeysEnabled()

    expect(shouldAutoCommit(config, projectRoot)).toBe(true)
    expect(shouldAutoPush(config, projectRoot)).toBe(true)

    const inside = await suppressAutoCommit(async (): Promise<GateSnapshot> => ({
      commit: shouldAutoCommit(config, projectRoot),
      push: shouldAutoPush(config, projectRoot),
    }))
    expect(inside).toEqual({ commit: false, push: false })

    // Both gates come back once the wrapped call completes.
    expect(shouldAutoCommit(config, projectRoot)).toBe(true)
    expect(shouldAutoPush(config, projectRoot)).toBe(true)
  })

  test('suppressAutoCommit restores the gates even when the wrapped call throws', async () => {
    const projectRoot = path.join(import.meta.dir, '../..')
    const config = allGitKeysEnabled()

    await expect(
      suppressAutoCommit(async () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')

    expect(shouldAutoCommit(config, projectRoot)).toBe(true)
    expect(shouldAutoPush(config, projectRoot)).toBe(true)
  })

  test('commitFiles passes the message and paths to git literally, never through a shell', async () => {
    const repo = await createWorkspace({ dirs: [], config: false })
    try {
      initGitRepo(repo)
      const git = (...args: string[]): string =>
        execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
      // Something the user staged on their own, which the commit must leave alone.
      await fs.writeFile(path.join(repo, 'unrelated.md'), 'mine\n')
      git('add', 'unrelated.md')

      // A list name an attacker controls, as it lands in `Create deck: <name>`,
      // and a file whose name a shell would also have expanded.
      const message = 'Create deck: $(touch pwned) `touch pwned2` "quoted"'
      const file = path.join(repo, '$(touch pwned3).md')
      await fs.writeFile(file, '1 Sol Ring\n')
      // A name git would read as an option without the `--`.
      const dashed = path.join(repo, '-n.md')
      await fs.writeFile(dashed, '1 Island\n')

      commitFiles([file, dashed], message, repo)

      expect(git('log', '-1', '--format=%B').trim()).toBe(message)
      expect(git('show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort()).toEqual([
        '$(touch pwned3).md',
        '-n.md',
      ])
      expect(git('diff', '--cached', '--name-only').trim()).toBe('unrelated.md')
      for (const marker of ['pwned', 'pwned2', 'pwned3']) {
        expect(existsSync(path.join(repo, marker))).toBe(false)
      }
    } finally {
      await removeWorkspace(repo)
    }
  })

  test('commitFiles leaves what the user staged alone when its own files hold no change', async () => {
    const repo = await createWorkspace({ dirs: [], config: false })
    try {
      initGitRepo(repo)
      const git = (...args: string[]): string =>
        execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
      const file = path.join(repo, 'deck.md')
      await fs.writeFile(file, '1 Sol Ring\n')
      expect(commitFiles([file], 'first', repo)).toBe(true)

      await fs.writeFile(path.join(repo, 'unrelated.md'), 'mine\n')
      git('add', 'unrelated.md')
      expect(commitFiles([file], 'unchanged', repo)).toBe(false)
      // A file that is gone and was never tracked names nothing to commit.
      expect(commitFiles([path.join(repo, 'never-tracked.md')], 'gone', repo)).toBe(false)
      expect(git('log', '--format=%s').trim()).toBe('first')
      expect(git('diff', '--cached', '--name-only').trim()).toBe('unrelated.md')

      // A tracked file that is gone is a deletion to commit.
      await fs.rm(file)
      expect(commitFiles([file, path.join(repo, 'never-tracked.md')], 'deleted', repo)).toBe(true)
      expect(git('ls-files').trim()).toBe('unrelated.md')
    } finally {
      await removeWorkspace(repo)
    }
  })

  test('commitFiles commits a rename of a file that was staged but never committed', async () => {
    const repo = await createWorkspace({ dirs: ['decks', 'wanted'], config: false })
    try {
      initGitRepo(repo)
      const git = (...args: string[]): string =>
        execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
      const [old, renamed] = ['old.md', 'new.md'].map((name) => path.join(repo, 'decks', name))
      // A file outside the folder git runs in, as the other side of a move is.
      const other = path.join(repo, 'wanted', 'list.md')
      await fs.writeFile(old!, '1 Sol Ring\n')
      git('add', '-A')
      await fs.rename(old!, renamed!)
      await fs.writeFile(other, '# Wanted\n')

      expect(commitFiles([old!, renamed!, other], 'renamed', path.join(repo, 'decks'))).toBe(true)
      expect(git('ls-tree', '-r', '--name-only', 'HEAD').trim().split('\n')).toEqual([
        'decks/new.md',
        'wanted/list.md',
      ])

      // Only the letter case changed: no failure, whatever the disk makes of it.
      const cased = path.join(repo, 'decks', 'New.md')
      await fs.rename(renamed!, cased)
      expect(() =>
        commitFiles([renamed!, cased], 'recased', path.join(repo, 'decks')),
      ).not.toThrow()
    } finally {
      await removeWorkspace(repo)
    }
  })

  test('gitFailureReason gives git’s own words without a password from the remote’s address', () => {
    const error = Object.assign(new Error('Command failed: git push'), {
      stdout: '',
      stderr: "fatal: unable to access 'https://me:s3@cret@example.com/x.git/'\n",
    })
    expect(gitFailureReason(error)).toBe("fatal: unable to access 'https://example.com/x.git/'")
    expect(gitFailureReason(new Error('spawn git ENOENT'))).toBe('spawn git ENOENT')
  })
})
