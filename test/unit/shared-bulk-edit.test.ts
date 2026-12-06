import { describe, expect, test } from 'bun:test'
import { sharedBulkEdit } from '../../src/editor/shared-bulk-edit'
import type { UseEditorResult } from '../../src/editor/editor-config'
import type { CardContextInfo } from '../../src/list-view/card-context'
import { contextInfoFromSelected } from '../../src/list-view/selected-to-context'
import { makeSelectedCard } from '../test-utils'

type Editor = UseEditorResult<unknown, unknown>

/** The editor as `sharedBulkEdit` sees it: only the members it forwards to are stubbed. */
const asEditor = (stub: Partial<Editor>): Editor => stub as Editor

const card = makeSelectedCard({ name: 'Sol Ring', cardIds: [4] })

test('sharedBulkEdit forwards each operation to the editor with the selection as context infos', () => {
  const calls: unknown[][] = []
  const editor = asEditor({
    refusesLineWithoutId: (cardIds) => cardIds.length === 0,
    startBulkChangePrinting: (...args) => calls.push(['changePrinting', ...args]),
    handleMoveCardsToSection: (...args) => calls.push(['moveToSection', ...args]),
    promptNewSectionForCards: (...args) => calls.push(['promptNewSection', ...args]),
    sectionOrder: () => ['Main'],
    moveTargets: () => [{ type: 'deck', name: 'Goblins' }],
  })
  const bulk = sharedBulkEdit(editor)
  const info = [contextInfoFromSelected(card)]

  bulk.changePrinting([card])
  bulk.moveToSection([card], 'Sideboard')
  bulk.promptNewSection([card])
  expect(calls).toEqual([
    ['changePrinting', info],
    ['moveToSection', info, 'Sideboard'],
    ['promptNewSection', info],
  ])
  expect(bulk.sections()).toEqual(['Main'])
  expect(bulk.moveTargets()).toEqual([{ type: 'deck', name: 'Goblins' }])
})

describe('the passthroughs read the editor live', () => {
  test('sections follow a rebound sectionOrder', () => {
    const editor = asEditor({ sectionOrder: () => ['Main'] })
    const bulk = sharedBulkEdit(editor)
    editor.sectionOrder = () => ['Main', 'Sideboard']
    expect(bulk.sections()).toEqual(['Main', 'Sideboard'])
  })

  test('moveTargets follow a rebound moveTargets', () => {
    const editor = asEditor({ moveTargets: () => [] })
    const bulk = sharedBulkEdit(editor)
    editor.moveTargets = () => [{ type: 'collection', name: 'Binder' }]
    expect(bulk.moveTargets()).toEqual([{ type: 'collection', name: 'Binder' }])
  })
})

describe('a section move of a selection without ids', () => {
  /** What the editor was asked: refusals, and the section moves forwarded to it. */
  type Seen = { refusals: number; moves: string[]; prompts: string[] }

  /** An editor answering `refusesLineWithoutId` as the real one does. */
  const seeing = (seen: Seen): Editor => {
    const names = (targets: readonly CardContextInfo[]) => targets.map((t) => t.cardName).join(', ')
    return asEditor({
      refusesLineWithoutId: (cardIds) => {
        if (cardIds.length > 0) return false
        seen.refusals++
        return true
      },
      handleMoveCardsToSection: (targets) => void seen.moves.push(names(targets)),
      promptNewSectionForCards: (targets) => void seen.prompts.push(names(targets)),
    })
  }
  const withoutId = makeSelectedCard({ name: 'Ponder', cardIds: [] })

  test('every card without an id: nothing is forwarded and the refusal is raised once', () => {
    const seen: Seen = { refusals: 0, moves: [], prompts: [] }
    const bulk = sharedBulkEdit(seeing(seen))
    bulk.moveToSection([withoutId, withoutId], 'Trades')
    expect(seen).toEqual({ refusals: 1, moves: [], prompts: [] })
    bulk.promptNewSection([withoutId])
    expect(seen).toEqual({ refusals: 2, moves: [], prompts: [] })
  })

  test('one card with an id: the selection is forwarded whole', () => {
    const seen: Seen = { refusals: 0, moves: [], prompts: [] }
    const bulk = sharedBulkEdit(seeing(seen))
    bulk.moveToSection([withoutId, card], 'Trades')
    bulk.promptNewSection([card])
    expect(seen).toEqual({ refusals: 0, moves: ['Ponder, Sol Ring'], prompts: ['Sol Ring'] })
  })

  test('an empty selection raises nothing', () => {
    const seen: Seen = { refusals: 0, moves: [], prompts: [] }
    const bulk = sharedBulkEdit(seeing(seen))
    bulk.moveToSection([], 'Trades')
    bulk.promptNewSection([])
    expect(seen.refusals).toBe(0)
  })
})
