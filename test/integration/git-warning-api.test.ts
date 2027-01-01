import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { handleListSave, type ListSaveResponse } from '../../src/admin/api/list-save'
import { handleHistorySave } from '../../src/admin/api/history'
import { handleListDelete } from '../../src/admin/api/list-lifecycle'
import type { GitWarningFields } from '../../src/admin/api/save-helpers'
import { createAddChange, type ChangeEvent } from '../../src/changes/change-event'
import { listSaveRequest } from '../../src/changes/wire-changes'
import { computeHash } from '../../src/changes/content-hash'
import { getCollectionsDir, getDefaultRitualConfig } from '../../src/config/ritual-config'
import { resolveFlatListFile } from '../../src/admin/api/list-file'
import { putConfig } from '../helpers/config-api'
import {
  bindWorkspace,
  initGitRepo,
  refuseCommits,
  writeCollectionFile,
  type BoundWorkspace,
} from '../helpers/workspace'

/**
 * A write whose files are saved answers success whatever git does next, and says
 * in `gitWarning` whether the commit or only the push failed.
 */

let ws: BoundWorkspace
let listPath: string

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: ws.dir, encoding: 'utf8', stdio: 'pipe' }).trim()
}

beforeEach(async () => {
  const { admin } = getDefaultRitualConfig()
  ws = await bindWorkspace({
    config: { admin: { ...admin, gitEnabled: true, gitAutoCommit: true, gitAutoPush: true } },
    init: true,
  })
  await writeCollectionFile(ws.dir, 'binder', {
    title: 'Binder',
    entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 }],
  })
  listPath = path.join(ws.dir, 'collections', 'binder.md')
  initGitRepo(ws.dir)
  git('add', '-A')
  git('commit', '-q', '-m', 'baseline')
  // A remote that cannot be reached, without touching the network.
  git('remote', 'add', 'origin', path.join(ws.dir, 'no-such-remote.git'))
  git('config', 'push.default', 'current')
})

afterEach(async () => {
  await ws.dispose()
})

async function save(changes: ChangeEvent[], contentHash: string): Promise<ListSaveResponse> {
  const response = await handleListSave(
    new Request('http://localhost/api/collection/binder/save', {
      method: 'POST',
      body: JSON.stringify(listSaveRequest(changes, contentHash)),
    }),
    'collection',
  )
  expect(response.status).toBe(200)
  return (await response.json()) as ListSaveResponse
}

const addCard = (name: string): ChangeEvent =>
  createAddChange(name, { set: 'lea', collectorNumber: '161' })

describe('git warnings on a saved write', () => {
  test('a push that fails leaves the save a success, and the next save goes through', async () => {
    const first = await save(
      [addCard('Lightning Bolt')],
      computeHash(await fs.readFile(listPath, 'utf8')),
    )
    expect(first.success).toBe(true)
    expect(first.gitWarning?.messageKey).toBe('admin.api.git.pushFailed')
    expect(String(first.gitWarning?.messageParams?.reason)).toContain('no-such-remote.git')
    expect(git('rev-list', '--count', 'HEAD')).toBe('2')

    const second = await save([addCard('Counterspell')], first.contentHash)
    expect(second.success).toBe(true)
    expect(await fs.readFile(listPath, 'utf8')).toContain('Counterspell')
    expect(git('rev-list', '--count', 'HEAD')).toBe('3')
  })

  test('a commit that fails is told apart from a push, with the hook’s own words', async () => {
    await refuseCommits(ws.dir)

    const saved = await save(
      [addCard('Lightning Bolt')],
      computeHash(await fs.readFile(listPath, 'utf8')),
    )
    expect(saved.gitWarning?.messageKey).toBe('admin.api.git.commitFailed')
    expect(saved.gitWarning?.messageParams).toEqual({ reason: 'hook says no' })
    expect(await fs.readFile(listPath, 'utf8')).toContain('Lightning Bolt')
    expect(git('rev-list', '--count', 'HEAD')).toBe('1')
  })

  test('a config file broken by hand does not fail a history save that landed', async () => {
    const request = (contentHash: string): Request =>
      new Request('http://localhost/api/history/collection/binder/save', {
        method: 'POST',
        body: JSON.stringify({ sets: [], contentHash }),
      })
    await fs.writeFile(path.join(ws.dir, 'ritual.config.json'), '{ "admin": ')

    const response = await handleHistorySave(request(computeHash('')))
    expect(response.status).toBe(200)
  })

  test('deleting a list git never tracked is not a git failure', async () => {
    await writeCollectionFile(ws.dir, 'loose', { title: 'Loose', entries: [] })
    const response = await handleListDelete(
      new Request('http://localhost/api/collection/loose', {
        method: 'DELETE',
        body: JSON.stringify({ confirmName: 'Loose' }),
      }),
      {
        kind: 'collection',
        getDir: getCollectionsDir,
        resolveFile: resolveFlatListFile,
      },
    )
    expect(response.status).toBe(200)
    expect(((await response.json()) as GitWarningFields).gitWarning).toBeUndefined()
    expect(git('rev-list', '--count', 'HEAD')).toBe('1')
  })

  test('a settings change is pushed like any other commit', async () => {
    const remote = path.join(ws.dir, 'no-such-remote.git')
    execFileSync('git', ['init', '-q', '--bare', remote], { stdio: 'pipe' })

    await putConfig({ searchDebounceMs: 250 })
    const subject = execFileSync('git', ['log', '-1', '--all', '--format=%s'], {
      cwd: remote,
      encoding: 'utf8',
    })
    expect(subject.trim()).toBe('Update ritual configuration')
  })
})
