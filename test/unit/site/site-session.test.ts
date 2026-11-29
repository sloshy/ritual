import { describe, expect, test } from 'bun:test'
import { createSignal, flush } from 'solid-js'
import type { NamedListRef } from '../../../src/list-view/combined-list'
import type { BulkEditBundle } from '../../../src/list-view/selection-edit-actions'
import type { CardNavTarget } from '../../../src/site/card-nav'
import { createSiteSession, type ActiveEditSession } from '../../../src/site/site-session'

const TARGET: CardNavTarget = { type: 'deck', slug: 'goblins', cardId: 3, name: 'Goblin Guide' }

/** An open editor; its bundle is never called here. */
const editorOn = (slug: string): ActiveEditSession => ({
  kind: 'deck',
  slug,
  bulkEdit: {} as BulkEditBundle,
})

describe('site session', () => {
  test('a card navigation is claimed once, stays pending, and a new request claims again', () => {
    const session = createSiteSession({ lists: () => [] })
    session.cardNav.request(TARGET)
    flush()
    const pending = session.cardNav.pending()
    expect(pending).toEqual(TARGET)
    expect(session.cardNav.take(pending!)).toBe(true)
    expect(session.cardNav.take(pending!)).toBe(false)
    expect(session.cardNav.pending()).toEqual(TARGET)

    session.cardNav.request(TARGET)
    flush()
    expect(session.cardNav.take(session.cardNav.pending()!)).toBe(true)
  })

  test('a registration removes only its own editor', () => {
    const session = createSiteSession({ lists: () => [] })
    const a = editorOn('a')
    const b = editorOn('b')
    const releaseA = session.editSession.register(a)
    const releaseB = session.editSession.register(b)
    releaseA()
    expect(session.editSession.current()).toBe(b)
    releaseB()
    expect(session.editSession.current()).toBeNull()
  })

  test('resolveListSlug reads the lists when it is called', () => {
    const [lists, setLists] = createSignal<readonly NamedListRef[]>([])
    const session = createSiteSession({ lists })
    expect(session.resolveListSlug({ type: 'deck', name: 'Goblins' })).toBeUndefined()
    setLists([{ type: 'deck', slug: 'goblins', name: 'Goblins' }])
    flush()
    expect(session.resolveListSlug({ type: 'deck', name: 'Goblins' })).toBe('goblins')
  })
})
