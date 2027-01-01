import type { LineCombine } from '../../../src/changes/deck-combine'
import { changeProblemMessage } from '../../../src/changes/change-problem-message'
import { locatedProblem } from '../../../src/changes/change-problem'
import { describe, it, expect, afterEach } from 'bun:test'
import { createAdminCommit } from '../../../src/admin/site/editor-commit'
import type { ChangeEvent } from '../../../src/changes/change-event'
import type { CommitContext, CommitResult } from '../../../src/editor/commit'
import {
  renderStatus,
  statusMessage,
  type EditorStatusMessage,
} from '../../../src/editor/editor-status'
import { tDynamic } from '../../../src/i18n/t'
import { currentLocale } from '../../../src/i18n/runtime'
import type { ListType } from '../../../src/list/list-type'
import type { MessageKey } from '../../../src/i18n/messages/en'
import { captureConsole } from '../../helpers/capture'
import { stubFetch, type StubbedFetch } from '../../helpers/stub-fetch'
import { apiMessage } from '../../../src/api/result'
import type { AssignedId } from '../../../src/editor/editor-save'
import type { SyncMessage } from '../../../src/sync/message'

const solRing: ChangeEvent = {
  id: 'session-1',
  timestamp: 5,
  action: 'add',
  cardName: 'Sol Ring',
  cardId: 3,
}

function commitContext(overrides: Partial<CommitContext> = {}): CommitContext {
  return {
    slug: 'My Deck',
    changes: [solRing],
    contentHash: 'hash-before',
    continueSession: true,
    pendingArt: [],
    ...overrides,
  }
}

/** One commit of {@link commitContext} through the admin sink for `listType`. */
function commit(
  listType: ListType = 'deck',
  overrides: Partial<CommitContext> = {},
): Promise<CommitResult> {
  return createAdminCommit(listType)(commitContext(overrides))
}

/** A failed commit showing one of the editor's own keys. */
function failedWith(key: MessageKey): CommitResult {
  return { kind: 'failed', message: statusMessage(key) }
}

/** A failed commit showing the server's own message, held whole. */
function failedWithServer(message: SyncMessage): CommitResult {
  return { kind: 'failed', message: { kind: 'message', message } }
}

/** An answer of the save route that throws instead (a request that never arrived). */
function throwing(error: Error): () => Response {
  return () => {
    throw error
  }
}

const assigned: AssignedId = { placeholder: -1, cardId: 7 }
const combine: LineCombine = {
  cardName: 'Sol Ring',
  section: 'Main',
  survivorId: 1,
  foldedId: 2,
  quantity: 1,
}
const conflict = apiMessage('admin.api.save.conflict', { listType: 'deck' })
const problem = changeProblemMessage(
  locatedProblem('field-invalid', { subject: { kind: 'save-change', index: 0 } }, { field: 'set' }),
)

/** One row: what the save route answers, and the commit result it comes to. */
type AnswerRow = [label: string, answer: () => Response, expected: CommitResult]

const ROWS: AnswerRow[] = [
  [
    'a landed save with nothing to add',
    () =>
      Response.json({
        success: true,
        contentHash: 'abc123',
      }),
    {
      kind: 'saved',
      contentHash: 'abc123',
      linesCombined: [],
      assignedIds: [],
      hasUnnamedLine: false,
      prunedCategories: [],
      notices: {
        linesCombined: undefined,
        prunedCategories: undefined,
        categoryWarnings: undefined,
      },
    },
  ],
  [
    'a landed save’s combined lines, for the model and the notice',
    () => Response.json({ success: true, contentHash: 'abc123', linesCombined: [combine] }),
    {
      kind: 'saved',
      contentHash: 'abc123',
      linesCombined: [combine],
      assignedIds: [],
      hasUnnamedLine: false,
      prunedCategories: [],
      notices: {
        linesCombined: [combine],
        prunedCategories: undefined,
        categoryWarnings: undefined,
      },
    },
  ],
  [
    "a landed save's new ids and pruned categories",
    () =>
      Response.json({
        success: true,
        contentHash: 'hash-after',
        assignedIds: [assigned],
        prunedCategories: ['Ramp'],
      }),
    {
      kind: 'saved',
      contentHash: 'hash-after',
      linesCombined: [],
      assignedIds: [assigned],
      hasUnnamedLine: false,
      prunedCategories: ['Ramp'],
      notices: {
        linesCombined: undefined,
        prunedCategories: ['Ramp'],
        categoryWarnings: undefined,
      },
    },
  ],
  [
    "a landed save's sidecar warnings, held as a notice",
    () =>
      Response.json({
        success: true,
        contentHash: 'hash-after',
        categoryWarnings: ['Sidecar unreadable.'],
      }),
    {
      kind: 'saved',
      contentHash: 'hash-after',
      linesCombined: [],
      assignedIds: [],
      hasUnnamedLine: false,
      prunedCategories: [],
      notices: {
        linesCombined: undefined,
        prunedCategories: undefined,
        categoryWarnings: ['Sidecar unreadable.'],
      },
    },
  ],
  [
    'a success without a content hash',
    () => Response.json({ success: true }),
    failedWith('ui.editor.saveFailed'),
  ],
  [
    'a success with an empty content hash',
    () => Response.json({ success: true, contentHash: '' }),
    failedWith('ui.editor.saveFailed'),
  ],
  [
    'an answer that is not a save answer',
    () =>
      Response.json({
        success: true,
        contentHash: 'h',
        assignedIds: [{ placeholder: 1, cardId: 7 }],
      }),
    failedWith('ui.editor.saveFailed'),
  ],
  [
    'a worded refusal at 200',
    () => Response.json({ success: false, message: 'Nothing was saved.' }),
    failedWithServer({ message: 'Nothing was saved.' }),
  ],
  [
    'a worded refusal at 400, its nested params kept',
    () => Response.json({ success: false, ...problem }, { status: 400 }),
    failedWithServer(problem),
  ],
  [
    'an unworded refusal',
    () => Response.json({ success: false }),
    failedWith('ui.editor.saveFailed'),
  ],
  [
    'a worded 409',
    () => Response.json({ success: false, conflict: true, ...conflict }, { status: 409 }),
    failedWithServer(conflict),
  ],
  [
    'a bare 409',
    () => Response.json({ success: false }, { status: 409 }),
    failedWith('ui.editor.saveConflict'),
  ],
  [
    'a conflict flag at 200',
    () => Response.json({ success: false, conflict: true }),
    failedWith('ui.editor.saveConflict'),
  ],
  [
    'a 502 whose body is not JSON',
    () => new Response('<html>Bad gateway</html>', { status: 502 }),
    failedWith('ui.editor.saveFailed'),
  ],
  [
    'a 409 whose body is not JSON: the conflict by its status',
    () => new Response('<html>Conflict</html>', { status: 409 }),
    failedWith('ui.editor.saveConflict'),
  ],
  [
    'a request that never arrived',
    throwing(new Error('Network error')),
    failedWith('ui.editor.saveRequestFailed'),
  ],
]

describe('createAdminCommit', () => {
  // Every case below installs its own stub. Restored after each one, or the
  // last stub leaks into every test file that runs after this one in the
  // same `bun test` process.
  let stubbed: StubbedFetch | undefined
  afterEach(() => {
    stubbed?.restore()
    stubbed = undefined
  })

  /** Answer every save POST through `answer`. */
  function stubSave(answer: () => Response): StubbedFetch {
    stubbed?.restore()
    stubbed = stubFetch({ '/api/': answer })
    return stubbed
  }

  it.each(ROWS)('%s', async (_label, answer, expected) => {
    stubSave(answer)
    expect(await commit()).toEqual(expected)
  })

  it('says when the save wrote a line none of its placeholders stands for', async () => {
    const added = (cardId: number) => ({ action: 'added', cardId, name: 'Sol Ring', quantity: 1 })
    const answer = (effects: object[]) => () =>
      Response.json({ success: true, contentHash: 'h', effects, assignedIds: [assigned] })
    stubSave(answer([added(7)]))
    expect(await commit()).toMatchObject({ kind: 'saved', hasUnnamedLine: false })
    stubSave(answer([added(7), added(8)]))
    expect(await commit()).toMatchObject({ kind: 'saved', hasUnnamedLine: true })
  })

  it('an aborted request is the request failure, and is not logged', async () => {
    stubSave(throwing(new DOMException('The operation was aborted.', 'AbortError')))

    const run = await captureConsole(['error'], () => commit())

    expect(run.result).toEqual(failedWith('ui.editor.saveRequestFailed'))
    expect(run.lines.error).toEqual([])
  })

  it('words its own fallbacks in English', async () => {
    const shown = (message: EditorStatusMessage): string =>
      renderStatus((key, params) => tDynamic(currentLocale(), key, params), message)
    const words = async (answer: () => Response): Promise<string> => {
      stubSave(answer)
      const result = await commit()
      if (result.kind !== 'failed') throw new Error('expected a failed commit')
      return shown(result.message)
    }

    expect(await words(() => Response.json({ success: true }))).toBe('Save failed')
    expect(await words(() => Response.json({ success: false }, { status: 409 }))).toBe(
      'Content has been modified. Please reload to continue editing.',
    )
    expect(await words(throwing(new Error('Network error')))).toBe('Failed to save changes')
  })

  it('names the lines whose art is written after the save', async () => {
    const fetched = stubSave(() => Response.json({ success: true, contentHash: 'abc123' }))
    await commit('deck', { pendingArt: [2] })
    expect(fetched.sent[0]?.body).toMatchObject({ pendingArt: [2] })
  })

  it.each([
    ['deck', 'My Deck', true, '/api/deck/My%20Deck/save'],
    ['collection', 'my binder', false, '/api/collection/my%20binder/save'],
  ] as const)(
    'posts only the wire-form changes, hash and session flag to the encoded save path (%s)',
    async (listType, slug, continueSession, url) => {
      const fetched = stubSave(() => Response.json({ success: true, contentHash: 'abc123' }))

      await commit(listType, { slug, continueSession })

      expect(fetched.sent).toHaveLength(1)
      const sent = fetched.sent[0]
      expect(sent?.url).toBe(url)
      expect(sent?.method).toBe('POST')
      expect(sent?.init?.headers).toEqual({ 'Content-Type': 'application/json' })
      expect(sent?.init?.credentials).toBe('same-origin')
      expect(sent?.body).toEqual({
        changes: [{ action: 'add', cardName: 'Sol Ring', cardId: 3 }],
        contentHash: 'hash-before',
        continueSession,
      })
    },
  )
})
