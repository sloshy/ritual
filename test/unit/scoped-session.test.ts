import { describe, expect, test } from 'bun:test'
import prompts from 'prompts'
import {
  buildAddTargetChoices,
  createScopedSession,
  createScopedSessionState,
  listsInScope,
  type ScopedSession,
  type ScopedSessionState,
  type ListScope,
} from '../../src/commands/session/scoped-session'
import type { ListType } from '../../src/list/list-type'
import {
  createCardSessionContext,
  similarCopyInput,
  type CardChoiceInput,
  type CardChoiceIntent,
  type CardSessionContext,
  type CardSessionStrategy,
  type EditableEntryItem,
  type SessionAddItem,
  type SessionChangeEditAction,
  type SessionChangeItem,
} from '../../src/commands/session/strategy'
import { buildInitialSessionConfig, type SessionConfig } from '../../src/commands/session/config'
import { saveCardSession } from '../../src/commands/session/loop'
import {
  trackListCreation,
  type OpenList,
  type UnifiedListRef,
} from '../../src/commands/session/edit-lists'
import { createAddChange, type ChangeEvent } from '../../src/changes/change-event'
import { stubTty } from '../test-utils'

// The add flow's list picker goes through `ask`, which refuses to prompt
// without a terminal; these tests simulate an interactive session via
// prompts.inject, so pretend stdin is a TTY.
stubTty({ stdin: true })

const sessionConfig: SessionConfig = buildInitialSessionConfig({}, undefined)

/** Everything a fake list's strategy recorded, so tests can assert on the routing. */
type Calls = {
  edited: number[]
  undone: number
  discardedChanges: number[]
  discardedAdds: number[]
  /** Session-change edit actions routed here, in order. */
  editedChanges: { index: number; action: SessionChangeEditAction }[]
  /** Card ids the Change Language shortcut targeted. */
  languageEdits: number[]
  applied: ChangeEvent[]
  copies: number
  handled: CardChoiceInput[]
  notes: string[]
  saved: number
}

type FakeList = {
  open: OpenList
  calls: Calls
  setDirty: (dirty: boolean) => void
  setNew: (isNew: boolean) => void
}

const addInput = (cardName: string, intent: CardChoiceIntent = 'add'): CardChoiceInput => ({
  cardName,
  preselected: null,
  forcePrompts: false,
  intent,
})

/** Answer the next "Add to which list?" prompt with an existing list. */
const pickList = (open: OpenList): void => prompts.inject([{ kind: 'list', open }])
/** Answer the next "Add to which list?" prompt with a create-new item. */
const pickNewList = (type: ListType): void => prompts.inject([{ kind: 'new', type }])
/** Escape the next prompt. */
const cancelPrompt = (): void => prompts.inject([new Error('cancelled')])

/**
 * A stand-in list whose strategy records which context it was handed. A scoped
 * session must always pass a list its *own* context, never the engine's.
 */
function fakeList(ref: UnifiedListRef, entries: EditableEntryItem[], changes: string[]): FakeList {
  const ctx = createCardSessionContext()
  let dirty = false
  let isNew = false
  const calls: Calls = {
    edited: [],
    undone: 0,
    discardedChanges: [],
    discardedAdds: [],
    editedChanges: [],
    languageEdits: [],
    applied: [],
    copies: 0,
    handled: [],
    notes: [],
    saved: 0,
  }
  const assertOwnCtx = (given: CardSessionContext): void => {
    expect(given).toBe(ctx)
  }
  const strategy: CardSessionStrategy = {
    managerLabel: `${ref.type} manager`,
    saveTarget: { filePath: ref.file, listName: ref.name },
    sessionConfig,
    updateConfig: async () => [],
    applyChange: (change) => calls.applied.push(change),
    receiveMove: () => {},
    persist: async () => {},
    hasUnsavedChanges: () => dirty,
    sessionSaved: () => {
      calls.saved++
    },
    noteAdded: (note) => calls.notes.push(note),
    handleCard: async (given, input) => {
      assertOwnCtx(given)
      calls.handled.push(input)
    },
    addAnotherCopy: async (given) => {
      assertOwnCtx(given)
      calls.copies++
    },
    listSessionAdds: (): SessionAddItem[] => changes.map((name) => ({ label: name, name })),
    discardSessionAdd: async (given, index) => {
      assertOwnCtx(given)
      calls.discardedAdds.push(index)
    },
    listSessionChanges: (): SessionChangeItem[] =>
      changes.map((label) => ({ label, editable: true })),
    discardSessionChange: async (given, index) => {
      assertOwnCtx(given)
      calls.discardedChanges.push(index)
    },
    editSessionChange: async (given, index, action) => {
      assertOwnCtx(given)
      calls.editedChanges.push({ index, action })
    },
    listEntries: () => entries,
    editEntry: async (given, cardId) => {
      assertOwnCtx(given)
      calls.edited.push(cardId)
    },
    editEntryLanguage: async (given, cardId) => {
      assertOwnCtx(given)
      calls.languageEdits.push(cardId)
    },
    lastEditUndoLabel: () => (changes.length > 0 ? `undo ${changes[0]}` : null),
    undoLastEdit: async (given) => {
      assertOwnCtx(given)
      calls.undone++
    },
  }
  return {
    open: { ref, strategy, ctx, isNew: () => isNew },
    calls,
    setDirty: (next) => {
      dirty = next
    },
    setNew: (next) => {
      isNew = next
    },
  }
}

const deckRef: UnifiedListRef = { type: 'deck', name: 'Winota', file: '/decks/winota.md' }
const binderRef: UnifiedListRef = { type: 'collection', name: 'Binder', file: '/collections/b.md' }
const wantedRef: UnifiedListRef = { type: 'wanted', name: 'To Buy', file: '/wanted/to-buy.md' }

/** Overrides for {@link scoped}; the defaults suit every test that ignores them. */
type SessionOverrides = {
  scope?: ListScope
  state?: ScopedSessionState
  saveAll?: () => Promise<boolean>
  createList?: (type: ListType) => Promise<OpenList | undefined>
}

/** `lists` is captured live, so a test's `createList` can push onto it. */
function scoped(lists: OpenList[], overrides: SessionOverrides = {}): ScopedSession {
  return createScopedSession({
    scope: overrides.scope ?? 'all',
    lists: () => lists,
    createList: overrides.createList ?? (async () => undefined),
    sessionConfig,
    saveAll: overrides.saveAll ?? (async () => true),
    state: overrides.state ?? createScopedSessionState(),
  })
}

type Fixture = { session: ScopedSession; deck: FakeList; binder: FakeList }

function fixture(): Fixture {
  // Both lists use card id 1, so only the synthetic keys can tell them apart.
  const deck = fakeList(deckRef, [{ label: '1 Sol Ring &1', cardId: 1 }], ['added Sol Ring'])
  const binder = fakeList(binderRef, [{ label: '- Mox Ruby &1', cardId: 1 }], [])
  return { session: scoped([deck.open, binder.open]), deck, binder }
}

describe('list scopes', () => {
  test('a scope spans only its own type, and `all` spans everything', () => {
    // This is what makes All Decks see only decks: a scoped session never
    // filters for itself, it edits exactly the lists it is handed.
    const refs = [deckRef, binderRef, wantedRef]
    expect(listsInScope('all', refs)).toEqual(refs)
    expect(listsInScope('deck', refs)).toEqual([deckRef])
    expect(listsInScope('collection', refs)).toEqual([binderRef])
    expect(listsInScope('wanted', refs)).toEqual([wantedRef])
  })

  test('a scope with no lists of its type spans nothing', () => {
    expect(listsInScope('deck', [binderRef, wantedRef])).toEqual([])
    expect(listsInScope('all', [])).toEqual([])
  })
})

describe('scoped session edit mode', () => {
  test('entries from every list are labelled with their list and routed by synthetic key', async () => {
    const { session, deck, binder } = fixture()
    const entries = session.strategy.listEntries()
    expect(entries).toHaveLength(2)
    expect(entries[0]!.label).toContain('Winota: 1 Sol Ring &1')
    expect(entries[1]!.label).toContain('Binder: - Mox Ruby &1')
    // Same underlying card id in both lists — distinct keys in the picker.
    expect(entries[0]!.cardId).not.toBe(entries[1]!.cardId)

    await session.strategy.editEntry(createCardSessionContext(), entries[1]!.cardId)
    expect(binder.calls.edited).toEqual([1])
    expect(deck.calls.edited).toEqual([])
  })

  test('keys from a stale render never resolve to a card', async () => {
    const { session, deck, binder } = fixture()
    const stale = session.strategy.listEntries()[0]!.cardId
    session.strategy.listEntries()

    await session.strategy.editEntry(createCardSessionContext(), stale)
    expect(deck.calls.edited).toEqual([])
    expect(binder.calls.edited).toEqual([])
  })

  test('undo last edit targets the list the last edit ran against', async () => {
    const { session, deck, binder } = fixture()
    expect(session.strategy.lastEditUndoLabel()).toBeNull()

    const entries = session.strategy.listEntries()
    await session.strategy.editEntry(createCardSessionContext(), entries[0]!.cardId)
    expect(session.strategy.lastEditUndoLabel()).toContain('Winota: undo added Sol Ring')

    await session.strategy.undoLastEdit(createCardSessionContext())
    expect(deck.calls.undone).toBe(1)
    expect(binder.calls.undone).toBe(0)
  })

  test('a list with nothing to undo reports no undo label', async () => {
    const { session, binder } = fixture()
    const entries = session.strategy.listEntries()
    await session.strategy.editEntry(createCardSessionContext(), entries[1]!.cardId)
    expect(binder.calls.edited).toEqual([1])
    expect(session.strategy.lastEditUndoLabel()).toBeNull()
  })
})

describe('scoped session changes', () => {
  test('changes are pooled across lists and discarded against their owner', async () => {
    const deck = fakeList(deckRef, [], ['added Sol Ring', 'removed Mox Ruby'])
    const binder = fakeList(binderRef, [], ['added Black Lotus'])
    const session = scoped([deck.open, binder.open])

    const labels = session.strategy.listSessionChanges().map((c) => c.label)
    expect(labels).toHaveLength(3)
    expect(labels[0]).toContain('Winota: added Sol Ring')
    expect(labels[1]).toContain('Winota: removed Mox Ruby')
    expect(labels[2]).toContain('Binder: added Black Lotus')

    // Index 2 is the binder's first change, not the deck's third.
    await session.strategy.discardSessionChange(createCardSessionContext(), 2)
    expect(binder.calls.discardedChanges).toEqual([0])
    expect(deck.calls.discardedChanges).toEqual([])
  })

  test('an edit routes to the owning list under that list’s own change index', async () => {
    const deck = fakeList(deckRef, [], ['added Sol Ring', 'removed Mox Ruby'])
    const binder = fakeList(binderRef, [], ['added Black Lotus'])
    const session = scoped([deck.open, binder.open])
    session.strategy.listSessionChanges()

    await session.strategy.editSessionChange(createCardSessionContext(), 2, 'language')
    expect(binder.calls.editedChanges).toEqual([{ index: 0, action: 'language' }])
    expect(deck.calls.editedChanges).toEqual([])
  })

  test('the Change Language shortcut follows the list the last card was added to', async () => {
    const { session, deck, binder } = fixture()
    const add = (name: string): Promise<void> =>
      session.strategy.handleCard(session.ctx(), {
        cardName: name,
        preselected: null,
        forcePrompts: false,
        intent: 'add',
      })

    // Nothing added yet: there is no active list, so nothing is edited.
    await session.strategy.editEntryLanguage(createCardSessionContext(), 4)
    expect(binder.calls.languageEdits).toEqual([])
    expect(deck.calls.languageEdits).toEqual([])

    pickList(binder.open)
    await add('Black Lotus')
    // A raw card id, not one of the scope's synthetic entry keys.
    await session.strategy.editEntryLanguage(createCardSessionContext(), 4)
    expect(binder.calls.languageEdits).toEqual([4])
    expect(deck.calls.languageEdits).toEqual([])

    // The active list moves with the next add, and so does the shortcut.
    pickList(deck.open)
    await add('Sol Ring')
    await session.strategy.editEntryLanguage(createCardSessionContext(), 7)
    expect(deck.calls.languageEdits).toEqual([7])
    expect(binder.calls.languageEdits).toEqual([4])
  })

  test('a pending list creation is pooled, and discarding it drops that list', async () => {
    const deck = fakeList(deckRef, [], ['added Sol Ring'])
    const wanted = fakeList(wantedRef, [{ label: '- Mox Ruby &1', cardId: 1 }], [])
    const lists = [deck.open, wanted.open]

    // The real creation wrapper, over a list the editor has not written yet.
    const tracked = trackListCreation(wanted.open.strategy, wantedRef, () => {
      lists.splice(lists.indexOf(created), 1)
    })
    const created: OpenList = { ...wanted.open, strategy: tracked.strategy, isNew: tracked.isNew }
    lists[1] = created

    const session = scoped(lists)
    const labels = session.strategy.listSessionChanges().map((c) => c.label)
    expect(labels).toHaveLength(2)
    expect(labels[0]).toContain('Winota: added Sol Ring')
    expect(labels[1]).toContain('To Buy: Created this wanted list')

    // Index 1 is the creation; discarding it removes the list from the session.
    await session.strategy.discardSessionChange(createCardSessionContext(), 1)
    const remaining = session.strategy.listSessionChanges().map((c) => c.label)
    expect(remaining).toHaveLength(1)
    expect(remaining[0]).toContain('Winota: added Sol Ring')
    expect(session.strategy.listEntries()).toEqual([])
    // The aggregate itself is not discarded — the other lists are still editable.
    expect(session.strategy.discarded).toBeUndefined()
  })

  test('a pending creation is blocked while its list still has card changes', () => {
    const wanted = fakeList(wantedRef, [], ['added Mox Ruby'])
    const { strategy } = trackListCreation(wanted.open.strategy, wantedRef, () => {})
    const session = scoped([{ ...wanted.open, strategy }])

    const [creation, card] = session.strategy.listSessionChanges()
    expect(creation?.label).toContain('To Buy: Created this wanted list')
    expect(creation?.blocked).toBe("discard this wanted list's 1 card change first")
    expect(card?.blocked).toBeUndefined()
  })
})

describe('scoped session add mode', () => {
  test('before the first add there is no active list to act on', async () => {
    const { session, deck, binder } = fixture()
    expect(session.ctx().lastAdded).toBeNull()
    expect(session.strategy.listSessionAdds?.()).toEqual([])

    // The last-added shortcuts are no-ops rather than misrouted adds.
    await session.strategy.addAnotherCopy(createCardSessionContext())
    session.strategy.applyChange(createAddChange('Sol Ring', {}))
    await session.strategy.handleCard(
      createCardSessionContext(),
      similarCopyInput({ name: 'Sol Ring', hasNote: false }),
    )
    expect(deck.calls.copies + binder.calls.copies).toBe(0)
    expect([...deck.calls.applied, ...binder.calls.applied]).toEqual([])
    expect([...deck.calls.handled, ...binder.calls.handled]).toEqual([])
  })

  test('adding a card asks for a list, then runs that list’s own add flow', async () => {
    const { session, deck, binder } = fixture()
    pickList(binder.open)

    const input = addInput('Sol Ring')
    await session.strategy.handleCard(createCardSessionContext(), input)

    // The picked list gets the untouched input, so its own per-type prompts run.
    expect(binder.calls.handled).toEqual([input])
    expect(deck.calls.handled).toEqual([])
    // ...and becomes the list the engine's last-added shortcuts now act on.
    expect(session.ctx()).toBe(binder.open.ctx)
  })

  test('cancelling the list prompt skips the card and leaves the active list alone', async () => {
    const { session, deck, binder } = fixture()
    pickList(deck.open)
    await session.strategy.handleCard(createCardSessionContext(), addInput('Sol Ring'))

    cancelPrompt()
    await session.strategy.handleCard(createCardSessionContext(), addInput('Mox Ruby'))

    expect(deck.calls.handled.map((i) => i.cardName)).toEqual(['Sol Ring'])
    expect(binder.calls.handled).toEqual([])
    expect(session.ctx()).toBe(deck.open.ctx)
  })

  test('the destination prompt offers every open list plus the create-new items', () => {
    const { deck, binder } = fixture()
    binder.setNew(true)
    const choices = buildAddTargetChoices([deck.open, binder.open], 'all')
    expect(choices).toHaveLength(5)
    expect(choices[0]!.title).toContain('Winota')
    // A list created this session is marked, since it has no file yet.
    expect(choices[1]!.title).toContain('Binder (new)')
    expect(choices.slice(2).map((c) => c.value)).toEqual([
      { kind: 'new', type: 'deck' },
      { kind: 'new', type: 'collection' },
      { kind: 'new', type: 'wanted' },
    ])
  })

  test('a single-type scope can only create a list of that type', () => {
    const { deck } = fixture()
    // Nothing to choose between: a list created here could only be a deck.
    const choices = buildAddTargetChoices([deck.open], 'deck')
    expect(choices).toHaveLength(2)
    expect(choices[0]!.title).toContain('Winota')
    expect(choices[1]!.value).toEqual({ kind: 'new', type: 'deck' })
    expect(buildAddTargetChoices([], 'wanted').map((c) => c.value)).toEqual([
      { kind: 'new', type: 'wanted' },
    ])
  })

  test('a single-type scope creates the list without asking for a type', async () => {
    const wanted = fakeList(wantedRef, [], [])
    const requested: ListType[] = []
    const lists: OpenList[] = []
    const session = scoped(lists, {
      scope: 'wanted',
      createList: async (type) => {
        requested.push(type)
        lists.push(wanted.open)
        return wanted.open
      },
    })

    pickNewList('wanted')
    await session.strategy.handleCard(createCardSessionContext(), addInput('Mox Ruby'))
    expect(requested).toEqual(['wanted'])
    expect(wanted.calls.handled.map((i) => i.cardName)).toEqual(['Mox Ruby'])
  })

  test('picking a create-new item adds the card to the freshly created list', async () => {
    const { deck, binder } = fixture()
    const lists = [deck.open, binder.open]
    const wanted = fakeList(wantedRef, [], [])
    wanted.setNew(true)

    const session = scoped(lists, {
      createList: async (type) => {
        expect(type).toBe('wanted')
        lists.push(wanted.open)
        return wanted.open
      },
    })

    pickNewList('wanted')
    const input = addInput('Mox Ruby')
    await session.strategy.handleCard(createCardSessionContext(), input)

    expect(wanted.calls.handled).toEqual([input])
    expect(session.ctx()).toBe(wanted.open.ctx)
    // The new list joins the session immediately, so edit mode sees it at once.
    expect(session.strategy.hasUnsavedChanges()).toBe(false)
    wanted.setDirty(true)
    expect(session.strategy.hasUnsavedChanges()).toBe(true)
  })

  test('abandoning the create-new prompts skips the card without an active list', async () => {
    const { session, deck, binder } = fixture()
    pickNewList('deck')
    await session.strategy.handleCard(createCardSessionContext(), addInput('Sol Ring'))

    // createList defaults to returning undefined (the user escaped the name prompt).
    expect(deck.calls.handled).toEqual([])
    expect(binder.calls.handled).toEqual([])
    expect(session.ctx().lastAdded).toBeNull()
  })

  test('editing the previous card stays on its list without re-prompting', async () => {
    const { session, deck, binder } = fixture()
    pickList(deck.open)
    await session.strategy.handleCard(createCardSessionContext(), addInput('Sol Ring'))

    // No injected answer: a prompt here would throw rather than pick a list.
    const edit = addInput('Sol Ring', 'edit-last')
    await session.strategy.handleCard(createCardSessionContext(), edit)

    expect(deck.calls.handled).toEqual([addInput('Sol Ring'), edit])
    expect(binder.calls.handled).toEqual([])
  })

  test('adding a similar copy stays on its list without re-prompting', async () => {
    const { session, deck, binder } = fixture()
    pickList(deck.open)
    await session.strategy.handleCard(createCardSessionContext(), addInput('Sol Ring'))

    // No injected answer: a prompt here would throw rather than pick a list.
    const similar = similarCopyInput({ name: 'Sol Ring', hasNote: false })
    await session.strategy.handleCard(createCardSessionContext(), similar)

    expect(deck.calls.handled).toEqual([addInput('Sol Ring'), similar])
    expect(binder.calls.handled).toEqual([])
  })

  test('the active list owns the engine context, the copy shortcut, and applied changes', async () => {
    const { session, deck, binder } = fixture()
    expect(session.ctx()).not.toBe(binder.open.ctx)

    pickList(binder.open)
    await session.strategy.handleCard(createCardSessionContext(), addInput('Mox Ruby'))

    // The engine reads `lastAdded` and the change count off this context, so it
    // must be the binder's own — that is where its note and copies will land.
    expect(session.ctx()).toBe(binder.open.ctx)

    await session.strategy.addAnotherCopy(createCardSessionContext())
    expect(binder.calls.copies).toBe(1)
    expect(deck.calls.copies).toBe(0)

    // The engine applies the note itself, then tells the strategy about it.
    const note = createAddChange('Mox Ruby', {})
    session.strategy.applyChange(note)
    session.strategy.noteAdded?.('foil pull')
    expect(binder.calls.applied).toEqual([note])
    expect(binder.calls.notes).toEqual(['foil pull'])
    expect(deck.calls.applied).toEqual([])
    expect(deck.calls.notes).toEqual([])

    // Undo Last Add is only ever offered for the last add, i.e. the active list.
    await session.strategy.discardSessionAdd?.(createCardSessionContext(), 0)
    expect(binder.calls.discardedAdds).toEqual([0])
    expect(deck.calls.discardedAdds).toEqual([])
  })

  test('the active list survives leaving the scoped session and coming back', async () => {
    const { deck, binder } = fixture()
    const state = createScopedSessionState()
    const build = (): ScopedSession => scoped([deck.open, binder.open], { state })

    pickList(binder.open)
    await build().strategy.handleCard(createCardSessionContext(), addInput('Mox Ruby'))

    // A fresh session over the same state still points at the binder.
    expect(build().ctx()).toBe(binder.open.ctx)
  })
})

describe('scoped session saving', () => {
  test('any list with pending changes or a dirty model makes the session unsaved', () => {
    const { session, deck, binder } = fixture()
    expect(session.strategy.hasUnsavedChanges()).toBe(false)

    // Dirty through the change events the engine tracks...
    deck.open.ctx.sessionChanges.push(createAddChange('Sol Ring', {}))
    expect(session.strategy.hasUnsavedChanges()).toBe(true)
    deck.open.ctx.sessionChanges.length = 0

    // ...or through the model alone (e.g. a deck format change).
    binder.setDirty(true)
    expect(session.strategy.hasUnsavedChanges()).toBe(true)
  })

  test('a save resets every open list, not just the active one', () => {
    const { session, deck, binder } = fixture()
    session.strategy.sessionSaved()
    expect(deck.calls.saved).toBe(1)
    expect(binder.calls.saved).toBe(1)
  })

  test('persisting the session saves all lists', async () => {
    const deck = fakeList(deckRef, [], [])
    const binder = fakeList(binderRef, [], [])
    let savedAll = 0
    const session = scoped([deck.open, binder.open], {
      saveAll: async () => {
        savedAll++
        return true
      },
    })
    await session.strategy.persist(createCardSessionContext())
    expect(savedAll).toBe(1)
  })

  test('it has no file of its own, so it cannot be saved as a single list', async () => {
    const { session } = fixture()
    expect(session.strategy.saveTarget).toBeNull()
    // Writing a changelog for "All Lists" would be nonsense — fail loudly instead.
    // eslint-disable-next-line @typescript-eslint/await-thenable -- bun:test's expect().rejects.toThrow() resolves at runtime but the Matchers type doesn't expose Promise.
    await expect(saveCardSession(session.strategy, createCardSessionContext())).rejects.toThrow(
      'one open list at a time',
    )
  })
})
