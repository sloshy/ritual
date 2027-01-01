import { afterEach, describe, expect, test } from 'bun:test'
import {
  changeRef,
  changeSegments,
  displayChangeFromEvent,
  displayHistoryChange,
  formatChange,
  renderChange,
} from '../../src/changes/change-message'
import {
  CHANGE_ACTIONS,
  createAddChange,
  createAddSectionChange,
  createMoveFromChange,
  createMoveToChange,
  createRemoveChange,
  createRemoveSectionChange,
  createRenameSectionChange,
  createSetCommanderChange,
  createSetFinishChange,
  createSetLabelChange,
  createAddTagChange,
  createRemoveTagChange,
  createSetLanguageChange,
  createSetNoteChange,
  createSetPrintingChange,
  createSetSectionChange,
  createSetCategoriesChange,
  createRenameCategoryChange,
  createSetCategoryOrderChange,
  createUnsetCommanderChange,
  formatChangeCore,
  type ChangeEvent,
  type ListRef,
} from '../../src/changes/change-event'
import { loadDictionary, resetI18nRuntime, setLocale } from '../../src/i18n/runtime'
import { localeTag } from '../../src/i18n/locale-tag-message'

/**
 * `changeMessage` is the single display renderer for every change action,
 * replacing the wording `src/site/changelog-format.ts` used to mirror beside
 * `formatChangeCore`. Two properties matter and are both pinned here:
 *
 * 1. Under the default `en` locale it renders **exactly** what the old site
 *    renderer produced (`prefix + cardName + suffix`), so the public site's
 *    changelog modal is byte-for-byte unchanged.
 * 2. It really does follow the active locale — a translated catalog changes the
 *    rendered text — which is what makes the `.changes.md` byte-invariance test
 *    in `test/integration/changelog-locale.test.ts` non-vacuous.
 */

/** Render an event the way the history surfaces do: past tense, no `&N`. */
function line(overrides: Partial<ChangeEvent> & { action: ChangeEvent['action'] }): string {
  return renderChange(
    displayHistoryChange({
      id: 'x',
      timestamp: 0,
      cardName: 'Lightning Bolt',
      ...overrides,
    } as ChangeEvent),
  )
}

afterEach(() => {
  resetI18nRuntime()
})

describe('changeMessage — history (persisted) events', () => {
  test('add — plain mainboard, with the &N deliberately not rendered', () => {
    expect(line({ action: 'add', cardId: 5 })).toBe('Added Lightning Bolt')
  })

  test('add — with printing annotation', () => {
    expect(line({ action: 'add', set: 'lea', collectorNumber: '161', finish: 'foil' })).toBe(
      'Added Lightning Bolt (LEA:161) [foil]',
    )
  })

  test('add — to a non-main board', () => {
    expect(line({ action: 'add', board: 'Maybeboard' })).toBe('Added Lightning Bolt to Maybeboard')
  })

  test('remove — from a non-main board', () => {
    expect(line({ action: 'remove', board: 'Sideboard' })).toBe(
      'Removed Lightning Bolt from Sideboard',
    )
  })

  test('set / unset commander', () => {
    expect(line({ action: 'set-commander' })).toBe('Set Lightning Bolt as commander')
    expect(line({ action: 'unset-commander' })).toBe('Unset Lightning Bolt as commander')
  })

  test('set-finish', () => {
    expect(line({ action: 'set-finish', finish: 'etched' })).toBe(
      'Set Lightning Bolt finish to etched',
    )
  })

  test('set-printing — descriptor, and the no-printing form', () => {
    expect(
      line({ action: 'set-printing', set: 'm10', collectorNumber: '146', finish: 'foil' }),
    ).toBe('Set Lightning Bolt printing to M10:146 [foil]')
    expect(line({ action: 'set-printing' })).toBe(
      'Set Lightning Bolt printing to no specific printing',
    )
    expect(
      line({ action: 'set-printing', set: 'm10', collectorNumber: '146', language: 'ja' }),
    ).toBe('Set Lightning Bolt printing to M10:146 [ja]')
  })

  test('add — annotates a non-en language after finish and condition', () => {
    expect(
      line({
        action: 'add',
        set: 'neo',
        collectorNumber: '234',
        finish: 'foil',
        condition: 'LP',
        language: 'ja',
      }),
    ).toBe('Added Lightning Bolt (NEO:234) [foil] [LP] [ja]')
    // en is the bare default and is never annotated.
    expect(line({ action: 'add', language: 'en' })).toBe('Added Lightning Bolt')
  })

  test('set-language — resolves the code to its name', () => {
    expect(line({ action: 'set-language', language: 'ja' })).toBe(
      'Set language of Lightning Bolt to Japanese',
    )
    // zhs is not a BCP-47 tag, so ICU has no name for it and the frozen English
    // table stands in — the case the Intl.DisplayNames fallback exists for.
    expect(line({ action: 'set-language', language: 'zhs' })).toBe(
      'Set language of Lightning Bolt to Simplified Chinese',
    )
  })

  test('set-note — text, embedded quotes, and the empty-note clear', () => {
    expect(line({ action: 'set-note', note: 'great vs aggro' })).toBe(
      'Set note on Lightning Bolt to "great vs aggro"',
    )
    expect(line({ action: 'set-note', note: 'a "quoted" note' })).toBe(
      'Set note on Lightning Bolt to "a "quoted" note"',
    )
    expect(line({ action: 'set-note', note: '' })).toBe('Cleared note on Lightning Bolt')
  })

  test('set-label — and the empty clear', () => {
    expect(line({ action: 'set-label', labels: ['sale', 'trade'] })).toBe(
      'Set labels on Lightning Bolt to [sale,trade]',
    )
    expect(line({ action: 'set-label', labels: [] })).toBe('Cleared labels on Lightning Bolt')
  })

  test('add-tag / remove-tag — the tag is quoted, never sigilled', () => {
    expect(line({ action: 'add-tag', tag: 'Card Draw' })).toBe(
      'Added tag "Card Draw" to Lightning Bolt',
    )
    expect(line({ action: 'remove-tag', tag: 'binder/trade' })).toBe(
      'Removed tag "binder/trade" from Lightning Bolt',
    )
  })

  test('section-structural events name no card', () => {
    expect(renderChange(displayHistoryChange(createAddSectionChange('Foils')))).toBe(
      'Added section "Foils"',
    )
    expect(renderChange(displayHistoryChange(createRemoveSectionChange('Foils')))).toBe(
      'Removed section "Foils"',
    )
    expect(renderChange(displayHistoryChange(createRenameSectionChange('Foils', 'Shinies')))).toBe(
      'Renamed section "Foils" to "Shinies"',
    )
    expect(line({ action: 'set-section', section: 'Foils' })).toBe(
      'Moved Lightning Bolt to section "Foils"',
    )
  })

  test('cross-list moves name the other list', () => {
    expect(line({ action: 'move-from', to: { type: 'deck', name: "Ryan's Burn" } })).toBe(
      "Moved Lightning Bolt to Deck 'Ryan's Burn'",
    )
    expect(
      line({
        action: 'move-to',
        from: { type: 'collection', name: 'Binder' },
        set: 'lea',
        collectorNumber: '161',
      }),
    ).toBe("Moved Lightning Bolt (LEA:161) from Collection 'Binder'")
  })

  test('set-categories — set and cleared', () => {
    expect(line({ action: 'set-categories', categories: ['Ramp', 'Artifacts'] })).toBe(
      'Set categories of Lightning Bolt to Ramp, Artifacts',
    )
    expect(line({ action: 'set-categories', categories: [] })).toBe(
      'Cleared categories of Lightning Bolt',
    )
  })

  test('rename-category', () => {
    expect(line({ action: 'rename-category', category: 'Draw', newCategory: 'Card Draw' })).toBe(
      'Renamed category "Draw" to "Card Draw"',
    )
  })

  test('set-category-order — set and cleared', () => {
    expect(line({ action: 'set-category-order', order: ['Ramp', 'Draw'] })).toBe(
      'Set category order to Ramp, Draw',
    )
    expect(line({ action: 'set-category-order', order: [] })).toBe('Cleared category order')
  })
})

describe('changeSegments', () => {
  test('isolates the card name as its own parameter segment', () => {
    const segments = changeSegments(
      displayHistoryChange(createAddChange('Sol Ring', { board: 'Sideboard' })),
    )
    expect(segments.filter((s) => s.kind === 'param' && s.name === 'name')).toHaveLength(1)
    expect(segments.map((s) => s.value).join('')).toBe('Added Sol Ring to Sideboard')
  })

  test('a section line has no card-name segment at all', () => {
    const segments = changeSegments(displayHistoryChange(createAddSectionChange('Foils')))
    expect(segments.some((s) => s.kind === 'param' && s.name === 'name')).toBe(false)
  })
})

describe('formatChange — pending change events', () => {
  const event = (overrides: Partial<ChangeEvent>): ChangeEvent =>
    ({
      id: 'x',
      timestamp: 0,
      cardName: 'Sol Ring',
      action: 'add',
      ...overrides,
    }) as ChangeEvent

  test('renders the present tense with the card-ID suffix', () => {
    expect(formatChange(event({ action: 'add', cardId: 5 }))).toBe('Add Sol Ring &5')
    // A line no save has written yet has no &N to show.
    expect(formatChange(event({ action: 'add', cardId: -1 }))).toBe('Add Sol Ring')
    expect(formatChange(event({ action: 'remove', board: 'Sideboard' }))).toBe(
      'Remove Sol Ring from Sideboard',
    )
  })

  test('agrees with the persisted past-tense line, modulo tense and quoting', () => {
    const change = event({ action: 'add', set: 'neo', collectorNumber: '234', cardId: 3 })
    expect(renderChange(displayChangeFromEvent(change, 'past'))).toBe('Added Sol Ring (NEO:234) &3')
    expect(formatChangeCore(change, { tense: 'past' })).toBe('Added Sol Ring (NEO:234) &3')
  })

  /**
   * The byte-identity net. `formatChange` used to *be*
   * `formatChangeCore(change, { tense: 'present' })`, so the English catalog
   * reproducing that string exactly — for every action, in both tenses — is
   * what proves the split moved no bytes. A typo in one catalog entry fails
   * here rather than in a screenshot six months from now.
   */
  test('the English catalog reproduces formatChangeCore for every action', () => {
    const list: ListRef = { type: 'deck', name: 'Standard Burn' }
    const events: ChangeEvent[] = [
      createAddChange('Sol Ring', {
        set: 'neo',
        collectorNumber: '234',
        finish: 'foil',
        condition: 'LP',
        language: 'ja',
        cardId: 1,
      }),
      createAddChange('Sol Ring', { board: 'Sideboard', cardId: 1 }),
      createAddChange('Sol Ring'),
      createRemoveChange('Sol Ring', { board: 'Maybeboard', cardId: 2 }),
      createRemoveChange('Sol Ring', { cardId: 2 }),
      createSetCommanderChange('Avacyn', { cardId: 3 }),
      createUnsetCommanderChange('Avacyn', { cardId: 3 }),
      createSetFinishChange('Sol Ring', { finish: 'etched', cardId: 4 }),
      createSetPrintingChange('Sol Ring', {
        set: 'm10',
        collectorNumber: '146',
        finish: 'foil',
        condition: 'NONE',
        cardId: 4,
      }),
      createSetPrintingChange('Sol Ring', { cardId: 4 }),
      createSetLanguageChange('Sol Ring', { language: 'zhs', cardId: 4 }),
      createSetNoteChange('Sol Ring', { note: 'ramp', cardId: 4 }),
      createSetNoteChange('Sol Ring', { note: '', cardId: 4 }),
      createSetLabelChange('Sol Ring', { labels: ['sale', 'trade'], cardId: 4 }),
      createSetLabelChange('Sol Ring', { labels: [], cardId: 4 }),
      createAddTagChange('Sol Ring', { tag: 'ramp', cardId: 4 }),
      createRemoveTagChange('Sol Ring', { tag: 'binder/trade', cardId: 4 }),
      createMoveFromChange('Sol Ring', { set: 'neo', collectorNumber: '234', cardId: 5, to: list }),
      createMoveToChange('Sol Ring', { cardId: 5, from: list }),
      createAddSectionChange('Foils'),
      createRemoveSectionChange('Foils'),
      createRenameSectionChange('Foils', 'Shinies'),
      createSetSectionChange('Sol Ring', 'Foils', 6),
      createSetCategoriesChange('Sol Ring', ['Ramp', 'Artifacts']),
      createSetCategoriesChange('Sol Ring', []),
      createRenameCategoryChange('Draw', 'Card Draw'),
      createSetCategoryOrderChange(['Ramp', 'Draw']),
      createSetCategoryOrderChange([]),
    ]
    // Every action variant is exercised, so a new one cannot slip in untested.
    expect(new Set(events.map((e) => e.action)).size).toBe(CHANGE_ACTIONS.length)

    for (const change of events) {
      expect(formatChange(change)).toBe(formatChangeCore(change, { tense: 'present' }))
      expect(renderChange(displayChangeFromEvent(change, 'past'))).toBe(
        formatChangeCore(change, { tense: 'past' }),
      )
    }
  })

  test('the one intended difference: a case-folded board displays as the board', () => {
    // The persisted line keeps the owner's spelling; the display names the board.
    const lower = createSetSectionChange('Sol Ring', 'sideboard', 6)
    expect(formatChangeCore(lower, { tense: 'present' })).toBe(
      'Move Sol Ring to section "sideboard" &6',
    )
    expect(formatChange(lower)).toBe('Move Sol Ring to section "Sideboard" &6')
  })
})

describe('changeMessage follows the active locale', () => {
  test('a translated catalog changes the rendered text but not the key', () => {
    loadDictionary(localeTag('xx'), {
      'domain.change.add': {
        $select: 'tense',
        present: 'AJOUTER {name}{annotation}{id}',
        past: 'AJOUTÉ {name}{annotation}{id}',
      },
    })
    setLocale(localeTag('xx'))
    expect(line({ action: 'add' })).toBe('AJOUTÉ Lightning Bolt')
    // A key the dictionary does not carry still renders, in English.
    expect(line({ action: 'remove' })).toBe('Removed Lightning Bolt')
  })
})

describe('a finish, board or section follows the reader', () => {
  test('each is named in the active locale; any other section stays as written', () => {
    loadDictionary(localeTag('xx'), {
      'site.finishChip.etched': 'GRAVÉ',
      'domain.board.sideboard': 'RÉSERVE',
      'domain.board.maybeboard': 'PEUT-ÊTRE',
    })
    setLocale(localeTag('xx'))
    expect(line({ action: 'set-finish', finish: 'etched' })).toBe(
      'Set Lightning Bolt finish to GRAVÉ',
    )
    expect(line({ action: 'add', board: 'Sideboard' })).toBe('Added Lightning Bolt to RÉSERVE')
    expect(line({ action: 'remove', board: 'Maybeboard' })).toBe(
      'Removed Lightning Bolt from PEUT-ÊTRE',
    )
    expect(line({ action: 'set-section', section: 'Sideboard' })).toBe(
      'Moved Lightning Bolt to section "RÉSERVE"',
    )
    expect(line({ action: 'set-section', section: 'Tokens' })).toBe(
      'Moved Lightning Bolt to section "Tokens"',
    )
    expect(
      line({ action: 'rename-section', section: 'Maybeboard', newSection: 'Considering' }),
    ).toBe('Renamed section "PEUT-ÊTRE" to "Considering"')
  })

  test('an unrendered description nests them, and a board still picks the board wording', () => {
    expect(changeRef(createRemoveChange('Sol Ring', { board: 'Sideboard', cardId: 2 }))).toEqual({
      messageKey: 'domain.change.removeFromBoard',
      messageParams: {
        tense: 'present',
        name: 'Sol Ring',
        annotation: '',
        board: { messageKey: 'domain.board.sideboard' },
        id: ' &2',
      },
    })
    expect(changeRef(createRenameSectionChange('Sideboard', 'Considering'))).toEqual({
      messageKey: 'domain.change.renameSection',
      messageParams: {
        tense: 'present',
        section: { messageKey: 'domain.board.sideboard' },
        newSection: 'Considering',
      },
    })
    // The main board is never annotated: an add to it takes the plain wording.
    expect(changeRef(createAddChange('Sol Ring', { board: 'Main', cardId: 2 }))).toEqual({
      messageKey: 'domain.change.add',
      messageParams: { tense: 'present', name: 'Sol Ring', annotation: '', id: ' &2' },
    })
    expect(changeRef(createSetFinishChange('Sol Ring', { finish: 'foil', cardId: 2 }))).toEqual({
      messageKey: 'domain.change.setFinish',
      messageParams: {
        name: 'Sol Ring',
        finish: { messageKey: 'site.finishChip.foil' },
        id: ' &2',
      },
    })
  })
})
