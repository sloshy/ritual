import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import prompts from 'prompts'
import {
  artSidecarPath,
  loadCardArt,
  serializeCardArtSidecar,
  type CardArtRef,
} from '../../src/list/card-art'
import { buildInitialSessionConfig } from '../../src/commands/session/config'
import { openListSession, saveOpenList, type OpenList } from '../../src/commands/session/edit-lists'
import { createSetPrintingChange } from '../../src/changes/change-event'
import { parseChangelog } from '../../src/changes/changelog-parser'
import { loadDeck } from '../../src/list/deck-io'
import { stubTty } from '../test-utils'
import { bindWorkspace, writeDeckFile, type BoundWorkspace } from '../helpers/workspace'
import { captureConsole } from '../helpers/capture'

/**
 * A `ritual edit` deck save combines the identical lines the session left
 * (#61). The combine itself is pinned by `deck-combine.test.ts`; this covers the
 * session wiring: the art it judges by (the sidecar plus the session's pending
 * art), the order art is committed and re-filed in, the warning when the
 * sidecar cannot be read, and the events reaching `.changes.md`.
 */

// The Set Custom Art action prompts through `ask`, which needs a terminal.
stubTty({ stdin: true })

const LTC = { set: 'ltc', collectorNumber: '284' }
const C19 = { set: 'c19', collectorNumber: '221' }
const ART_A: CardArtRef = { url: 'https://example.test/a.png' }
const ART_B: CardArtRef = { url: 'https://example.test/b.png' }

let ws: BoundWorkspace

beforeEach(async () => {
  ws = await bindWorkspace({ config: false })
})

afterEach(async () => {
  await ws.dispose()
})

const deckFile = (): string => path.join(ws.dir, 'decks', 'doubled.md')

/** Sol Ring in LTC (`&1`) and C19 (`&2`), opened in a session, with `art` on disk. */
async function openDoubledDeck(art?: Map<number, CardArtRef>): Promise<OpenList> {
  await writeDeckFile(ws.dir, 'doubled', {
    name: 'Doubled',
    frontMatter: { format: 'commander' },
    cards: [
      { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 1 },
      { quantity: 1, name: 'Sol Ring', ...C19, cardId: 2 },
    ],
  })
  if (art) await fs.writeFile(artSidecarPath(deckFile()), serializeCardArtSidecar(art))
  return openListSession(
    { type: 'deck', name: 'Doubled', file: deckFile() },
    buildInitialSessionConfig({}, undefined),
    true,
  )
}

/** Make `&2` identical to `&1` by moving it onto the LTC printing. */
function matchPrintings(deck: OpenList): void {
  deck.strategy.applyChange(createSetPrintingChange('Sol Ring', { ...LTC, cardId: 2 }))
}

/** Stage custom art on a line the way the editor's Set Custom Art action does. */
async function stageArt(deck: OpenList, cardId: number, ref: CardArtRef & { url: string }) {
  prompts.inject(['art', 'url', ref.url])
  await deck.strategy.editEntry(deck.ctx, cardId)
}

async function savedLines(): Promise<[number | undefined, number][]> {
  const { deck } = await loadDeck(deckFile())
  return deck.sections.flatMap((s) =>
    s.cards.map((c): [number | undefined, number] => [c.cardId, c.quantity]),
  )
}

async function savedArt(): Promise<[number, CardArtRef][]> {
  const art = await loadCardArt(deckFile())
  if (!art.ok) throw new Error('art sidecar unreadable')
  return [...art.art]
}

async function loggedEvents(): Promise<string[]> {
  const changelog = Bun.file(deckFile().replace(/\.md$/, '.changes.md'))
  if (!(await changelog.exists())) return []
  return parseChangelog(await changelog.text())
    .pages.reverse()
    .flatMap((page) =>
      page.changes.map(
        (c) => `${c.action} ${'cardId' in c ? c.cardId : ''} ${'set' in c ? (c.set ?? '') : ''}`,
      ),
    )
}

describe('a deck save in the editor combines identical lines', () => {
  test('records the combine in .changes.md after the session’s own events', async () => {
    const deck = await openDoubledDeck()
    matchPrintings(deck)
    // `applyChange` changes the model only; record the edit as the editor would.
    deck.ctx.sessionChanges.push(createSetPrintingChange('Sol Ring', { ...LTC, cardId: 2 }))

    const { lines } = await captureConsole(['log'], () => saveOpenList(deck, () => [deck]))

    expect(await savedLines()).toEqual([[1, 2]])
    expect(await loggedEvents()).toEqual(['set-printing 2 ltc', 'remove 2 ltc', 'add 1 ltc'])
    expect(lines.log.join('\n')).toContain(
      'Combined 1 identical line into the line above it: Sol Ring',
    )
  })

  test('art staged on the folded line in the session follows it to the survivor', async () => {
    const deck = await openDoubledDeck()
    await stageArt(deck, 2, ART_B)
    matchPrintings(deck)

    expect(await saveOpenList(deck, () => [deck])).toBe(true)

    expect(await savedLines()).toEqual([[1, 2]])
    expect(await savedArt()).toEqual([[1, ART_B]])
  })

  // Judged by the art the save will leave: the sidecar, and the session's pending art over it.
  test.each([
    [
      'in the sidecar',
      new Map([
        [1, ART_A],
        [2, ART_B],
      ]),
      false,
    ],
    ['staged in the session', new Map([[1, ART_A]]), true],
  ])('lines whose art differs %s stay apart', async (_where, onDisk, stageB) => {
    const deck = await openDoubledDeck(onDisk)
    if (stageB) await stageArt(deck, 2, ART_B)
    matchPrintings(deck)

    expect(await saveOpenList(deck, () => [deck])).toBe(true)

    expect(await savedLines()).toEqual([
      [1, 1],
      [2, 1],
    ])
    expect(deck.ctx.sessionChanges.filter((c) => c.action === 'remove')).toEqual([])
    expect(await savedArt()).toEqual([
      [1, ART_A],
      [2, ART_B],
    ])
  })

  test('an unreadable art sidecar keeps the lines apart, with a warning only when it matters', async () => {
    const deck = await openDoubledDeck()
    await fs.writeFile(artSidecarPath(deckFile()), '{ not json')

    // Nothing identical yet: no combine was possible, so nothing to warn about.
    deck.strategy.applyChange(
      createSetPrintingChange('Sol Ring', { ...LTC, finish: 'foil', cardId: 2 }),
    )
    const quiet = await captureConsole(['warn'], () => saveOpenList(deck, () => [deck]))
    expect(quiet.lines.warn.join('\n')).not.toContain('Identical lines')

    matchPrintings(deck)
    const { lines } = await captureConsole(['warn'], () => saveOpenList(deck, () => [deck]))

    expect(await savedLines()).toEqual([
      [1, 1],
      [2, 1],
    ])
    expect(lines.warn.join('\n')).toContain('Identical lines were left apart')
    expect(await fs.readFile(artSidecarPath(deckFile()), 'utf-8')).toBe('{ not json')
  })
})
