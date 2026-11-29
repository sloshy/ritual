import { changeProblemMessage } from '../../../src/changes/change-problem-message'
import { locatedProblem } from '../../../src/changes/change-problem'
import { describe, it, expect, afterEach } from 'bun:test'
import { parseSaveResponse, saveEditorChanges } from '../../../src/editor/saveEditorChanges'
import type { CommitResult } from '../../../src/editor/commit'
import { renderStatus, type EditorStatusMessage } from '../../../src/editor/editor-status'
import { tDynamic } from '../../../src/i18n/t'
import { currentLocale } from '../../../src/i18n/runtime'
import { stubFetch, type StubbedFetch } from '../../helpers/stub-fetch'
import { apiMessage } from '../../../src/api/result'
import type { SaveEffect } from '../../../src/changes/save-effects'

describe('saveEditorChanges', () => {
  /**
   * What a stored status message renders to. The result holds `{ key, params }`
   * so a locale switch can re-render it, but what these cases are about is the
   * wording the user ends up seeing, so they assert on that.
   */
  const shown = (message: EditorStatusMessage): string =>
    renderStatus((key, params) => tDynamic(currentLocale(), key, params), message)

  /** The wording of a failed result; fails the case for a landed one. */
  const failure = (result: CommitResult): string => {
    if (result.kind !== 'failed') throw new Error('expected a failed commit')
    return shown(result.message)
  }

  // Every case below installs its own stub. Restored after each one, or the
  // last stub — a 400 refusal — leaks into every test file that runs after this
  // one in the same `bun test` process.
  let stubbed: StubbedFetch | undefined
  afterEach(() => {
    stubbed?.restore()
    stubbed = undefined
  })

  /** Answer every save POST with `body`, at `status` when the case is about one. */
  function stubSave(body: unknown, status?: number): void {
    stubbed?.restore()
    stubbed = stubFetch({ '/api/': () => Response.json(body, status ? { status } : undefined) })
  }

  it('maps a landed save onto a saved result, its notices held as data', async () => {
    stubSave({
      success: true,
      contentHash: 'abc123',
      droppedNotes: [{ cardName: 'Sol Ring', cardId: 3, note: 'from trade' }],
    })

    expect(await saveEditorChanges('/api/test/save', { data: 'test' })).toEqual({
      kind: 'saved',
      contentHash: 'abc123',
      effects: [],
      prunedCategories: [],
      notices: {
        droppedNotes: [{ cardName: 'Sol Ring', cardId: 3, note: 'from trade' }],
        prunedCategories: undefined,
        categoryWarnings: undefined,
      },
    })
  })

  it('a success without a content hash is no landed save', async () => {
    stubSave({ success: true })

    expect(failure(await saveEditorChanges('/api/test/save', {}))).toBe('Save failed')
  })

  it('words a refusal with the server’s message, or the fallback without one', async () => {
    type SaveErrorCase = {
      response: { success: boolean; message?: string }
      expected: string
    }
    const cases: SaveErrorCase[] = [
      { response: { success: false, message: 'Bad request data' }, expected: 'Bad request data' },
      { response: { success: false }, expected: 'Save failed' },
    ]

    for (const { response, expected } of cases) {
      stubSave(response)
      expect(failure(await saveEditorChanges('/api/test/save', {}))).toBe(expected)
    }
  })

  it('a request that fails is a failed result, not a rejection', async () => {
    stubbed = stubFetch({
      '/api/': () => {
        throw new Error('Network error')
      },
    })

    expect(failure(await saveEditorChanges('/api/test/save', {}))).toBe('Failed to save changes')
  })

  it('sends correct request configuration', async () => {
    stubSave({ success: true, contentHash: 'abc123' })

    const body = { changes: [{ action: 'add', cardName: 'Sol Ring' }], contentHash: 'abc123' }
    await saveEditorChanges('/api/collection/my-col/save', body)

    const sent = stubbed?.sent[0]
    expect(sent?.url).toBe('/api/collection/my-col/save')
    expect(sent?.method).toBe('POST')
    expect(sent?.init?.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(sent?.init?.credentials).toBe('same-origin')
    expect(sent?.init?.body).toBe(JSON.stringify(body))
  })

  it('words a 409 with the server’s message', async () => {
    stubSave(
      {
        success: false,
        conflict: true,
        message: 'Deck has been modified since you loaded it. Please reload.',
      },
      409,
    )

    expect(failure(await saveEditorChanges('/api/test/save', {}))).toBe(
      'Deck has been modified since you loaded it. Please reload.',
    )
  })

  it('words a bare 409 with the conflict fallback', async () => {
    stubSave({ success: false }, 409)
    expect(failure(await saveEditorChanges('/api/test/save', {}))).toBe(
      'Content has been modified. Please reload to continue editing.',
    )
  })

  it('a success with an empty content hash is no landed save', async () => {
    stubSave({ success: true, contentHash: '' })
    expect(failure(await saveEditorChanges('/api/test/save', {}))).toBe('Save failed')
  })

  it('a body that is not JSON is a failed save', async () => {
    stubbed?.restore()
    stubbed = stubFetch({
      '/api/': () => new Response('<html>Bad gateway</html>', { status: 502 }),
    })
    expect(failure(await saveEditorChanges('/api/test/save', {}))).toBe('Save failed')
  })

  it('an answer that is not a save answer is a failed save', async () => {
    stubSave({ success: true, contentHash: 'h', effects: [{ action: 'added', cardId: 1.5 }] })
    expect(failure(await saveEditorChanges('/api/test/save', {}))).toBe('Save failed')
  })

  it('words a conflict flag without 409 status with the conflict fallback', async () => {
    stubSave({ success: false, conflict: true }, 200)

    expect(failure(await saveEditorChanges('/api/test/save', {}))).toBe(
      'Content has been modified. Please reload to continue editing.',
    )
  })

  it('holds its own wording and every server refusal unrendered', async () => {
    const recorded: EditorStatusMessage[] = []
    const capture = (result: CommitResult): void => {
      if (result.kind === 'failed') recorded.push(result.message)
    }

    stubSave({ success: true })
    capture(await saveEditorChanges('/api/test/save', {}))

    stubSave({ success: false, message: 'Bad request data' }, 400)
    capture(await saveEditorChanges('/api/test/save', {}))

    // A refusal carrying a key is held as the whole message it sent, so a
    // language switch relabels it like the editor's own wording — nested
    // params (a decode problem's record) included.
    const conflict = apiMessage('admin.api.save.conflict', { listType: 'deck' })
    stubSave({ success: false, conflict: true, ...conflict }, 409)
    capture(await saveEditorChanges('/api/test/save', {}))

    const problem = changeProblemMessage(
      locatedProblem(
        'field-invalid',
        { subject: { kind: 'save-change', index: 0 } },
        { field: 'set' },
      ),
    )
    stubSave({ success: false, ...problem }, 400)
    capture(await saveEditorChanges('/api/test/save', {}))

    expect(recorded).toEqual([
      { kind: 'key', key: 'ui.editor.saveFailed', params: undefined },
      { kind: 'message', message: { message: 'Bad request data' } },
      { kind: 'message', message: conflict },
      { kind: 'message', message: problem },
    ])
  })
})

describe('parseSaveResponse', () => {
  const effect: SaveEffect = { action: 'updated', cardId: 3, name: 'Sol Ring', quantity: 1 }

  it('accepts a landed answer and a refusal', () => {
    const landed = { success: true, contentHash: 'h', effects: [effect], prunedCategories: ['X'] }
    expect(parseSaveResponse(landed)).toBe(landed)
    expect(parseSaveResponse({ success: false, message: 'No.' })).toEqual({
      success: false,
      message: 'No.',
    })
  })

  it('refuses a body the editor could not follow', () => {
    for (const raw of [
      null,
      'saved',
      [],
      {},
      { success: 'yes' },
      { success: true },
      { success: true, contentHash: '' },
      { success: true, contentHash: 'h', effects: {} },
      { success: true, contentHash: 'h', effects: [{ ...effect, cardId: '3' }] },
      { success: true, contentHash: 'h', effects: [{ ...effect, previousCardId: 2.5 }] },
      { success: true, contentHash: 'h', effects: [{ ...effect, action: 'moved' }] },
      { success: true, contentHash: 'h', prunedCategories: [1] },
      { success: true, contentHash: 'h', categoryWarnings: 'bad' },
      { success: true, contentHash: 'h', droppedNotes: [{ cardName: 'X' }] },
    ]) {
      expect(parseSaveResponse(raw)).toBeNull()
    }
  })
})
