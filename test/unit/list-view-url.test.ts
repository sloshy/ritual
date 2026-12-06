import { describe, test, expect } from 'bun:test'
import {
  type ListViewDefaults,
  type ListViewState,
  carriesListView,
  hasListViewParams,
  linkSession,
  listViewQuery,
  listViewOverridesOf,
  namesListView,
  parseListViewParams,
  readUrlSession,
  withLabelsParam,
  withListViewQuery,
  writeListViewParams,
} from '../../src/site/list-view-url'
import { hashQuery, routeOf } from '../../src/site/routing'
import { TRADE_PARAMS } from '../../src/site/trade-url-encode'
import { type CardFilters, createDefaultCardFilters } from '../../src/site/card-filters'

const DEFAULTS: ListViewDefaults = { groupBy: 'type', sortBy: 'name' }

function defaultState(overrides?: Partial<ListViewState>): ListViewState {
  return {
    viewMode: 'binder',
    cardSize: 'large',
    groupBy: 'type',
    sortLayers: [{ sortBy: 'name', reverse: false }],
    reverseGroups: false,
    priceGroupStrategy: 'archidekt',
    sellMode: false,
    buyer: 'cardkingdom',
    filters: createDefaultCardFilters(),
    ...overrides,
  }
}

function encode(state: ListViewState, defaults: ListViewDefaults = DEFAULTS): URLSearchParams {
  const params = new URLSearchParams()
  writeListViewParams(params, state, defaults)
  return params
}

/** One row per numeric filter (mana value, price, copies); they share identical gating. */
type NumericFilterCase = {
  key: 'manaValue' | 'price' | 'copies'
  opKey: 'manaValueOp' | 'priceOp' | 'copiesOp'
  param: string
  opParam: string
  /** Representative non-zero value (also used as the URL token). */
  value: number
}

const NUMERIC_FILTERS: NumericFilterCase[] = [
  { key: 'manaValue', opKey: 'manaValueOp', param: 'mv', opParam: 'mvOp', value: 3 },
  { key: 'price', opKey: 'priceOp', param: 'price', opParam: 'priceOp', value: 5.25 },
  { key: 'copies', opKey: 'copiesOp', param: 'copies', opParam: 'copiesOp', value: 2 },
]

describe('writeListViewParams', () => {
  test('a fully default state writes no parameters', () => {
    expect(encode(defaultState()).toString()).toBe('')
  })

  test('only non-default toolbar values are written', () => {
    const params = encode(
      defaultState({
        viewMode: 'list',
        cardSize: 'small',
        groupBy: 'cmc',
        sortLayers: [{ sortBy: 'price', reverse: true }],
        reverseGroups: true,
        priceGroupStrategy: 'ten',
      }),
    )
    expect(params.get('view')).toBe('list')
    expect(params.get('size')).toBe('small')
    expect(params.get('group')).toBe('cmc')
    // A single reversed layer encodes as the field with a leading '-'.
    expect(params.get('sort')).toBe('-price')
    expect(params.get('revSections')).toBe('1')
    expect(params.get('bracket')).toBe('ten')
  })

  test('a reversed layer on the default field is still written (direction deviates)', () => {
    // DEFAULTS.sortBy is 'name'; a single non-reversed 'name' layer is omitted, but
    // reversing it deviates from the default and must survive as '-name'.
    const params = encode(defaultState({ sortLayers: [{ sortBy: 'name', reverse: true }] }))
    expect(params.get('sort')).toBe('-name')
  })

  test('multiple sort layers encode as a comma-separated list', () => {
    const params = encode(
      defaultState({
        sortLayers: [
          { sortBy: 'name', reverse: false },
          { sortBy: 'price', reverse: true },
          { sortBy: 'cmc', reverse: false },
        ],
      }),
    )
    expect(params.get('sort')).toBe('name,-price,cmc')
  })

  test('group and sort matching the page defaults are omitted', () => {
    const params = encode(defaultState({ groupBy: 'type' }), {
      groupBy: 'type',
      sortBy: 'name',
    })
    expect(params.has('group')).toBe(false)
    expect(params.has('sort')).toBe(false)
  })

  test('a value equal to a non-default page default is omitted', () => {
    // Page default group is 'section'; selecting 'section' should not appear.
    const params = encode(defaultState({ groupBy: 'section' }), {
      groupBy: 'section',
      sortBy: 'file-order',
    })
    expect(params.has('group')).toBe(false)
  })

  test('active filters are written; colors join in canonical order', () => {
    const filters = createDefaultCardFilters()
    filters.hideLands = true
    filters.name = ' bolt '
    filters.colors = ['W', 'U', 'B']
    filters.setCodes = ['mkm', 'lea']
    filters.cardTypes = ['instant', 'goblin']
    filters.manaValue = 3
    const params = encode(defaultState({ filters }))
    expect(params.get('noLands')).toBe('1')
    expect(params.get('name')).toBe('bolt')
    expect(params.get('colors')).toBe('WUB')
    expect(params.get('sets')).toBe('mkm,lea')
    expect(params.get('types')).toBe('instant,goblin')
    expect(params.get('mv')).toBe('3')
  })

  test("colorless is written into the colors param as a leading 'C' and round-trips", () => {
    const filters = createDefaultCardFilters()
    filters.colorless = true
    // Colorless alone still activates the color filter, with no WUBRG letters.
    expect(encode(defaultState({ filters })).get('colors')).toBe('C')

    filters.colors = ['W', 'U']
    const params = encode(defaultState({ filters }))
    expect(params.get('colors')).toBe('CWU')

    const parsed = parseListViewParams(params)
    expect(parsed.filters?.colorless).toBe(true)
    expect(parsed.filters?.colors).toEqual(['W', 'U'])
  })

  // The colors param and its colorMode sub-option share one "is the color filter
  // active" check, so a colorless-only selection must still carry a non-default mode.
  test('a colorless-only selection still writes a non-default colorMode', () => {
    const filters = createDefaultCardFilters()
    filters.colorless = true
    filters.colorMode = 'exclude'
    const params = encode(defaultState({ filters }))
    expect(params.get('colors')).toBe('C')
    expect(params.get('colorMode')).toBe('exclude')
  })

  test('filter sub-options are written only when their parent filter is active', () => {
    const filters = createDefaultCardFilters()
    filters.colorMode = 'exact'
    filters.setCodeMode = 'exclude'
    filters.cardTypeMode = 'exclude'
    filters.manaValueOp = '>='
    // No colors / sets / types / manaValue set, so the sub-options stay out of the URL.
    expect(encode(defaultState({ filters })).toString()).toBe('')

    filters.colors = ['R']
    filters.setCodes = ['mkm']
    filters.cardTypes = ['dragon']
    filters.manaValue = 5
    const params = encode(defaultState({ filters }))
    expect(params.get('colorMode')).toBe('exact')
    expect(params.get('setMode')).toBe('exclude')
    expect(params.get('typeMode')).toBe('exclude')
    expect(params.get('mvOp')).toBe('>=')
  })

  test('sub-options at their default stay out of the URL even when the parent is active', () => {
    const filters = createDefaultCardFilters()
    filters.colors = ['R'] // colorMode left at default 'subset'
    filters.setCodes = ['mkm'] // setCodeMode left at default 'include'
    filters.cardTypes = ['dragon'] // cardTypeMode left at default 'exact'
    filters.manaValue = 5 // manaValueOp left at default '='
    const params = encode(defaultState({ filters }))
    expect(params.has('colorMode')).toBe(false)
    expect(params.has('setMode')).toBe(false)
    expect(params.has('typeMode')).toBe(false)
    expect(params.has('mvOp')).toBe(false)
  })

  // Mana value, price, and copies share the same write gating: the value is
  // written whenever set (including 0 — a meaningful filter, not "unset"), and
  // the operator only alongside a value and only when non-default.
  for (const { key, opKey, param, opParam, value } of NUMERIC_FILTERS) {
    test(`an active ${param} filter and its non-default operator are written`, () => {
      const filters = createDefaultCardFilters()
      filters[key] = value
      filters[opKey] = '>='
      const params = encode(defaultState({ filters }))
      expect(params.get(param)).toBe(String(value))
      expect(params.get(opParam)).toBe('>=')
    })

    test(`${opParam} at its default stays out of the URL, and a ${param} of 0 is written`, () => {
      const filters = createDefaultCardFilters()
      filters[key] = 0 // operator left at default '='
      const params = encode(defaultState({ filters }))
      expect(params.get(param)).toBe('0')
      expect(params.has(opParam)).toBe(false)
    })

    test(`${opParam} alone (no ${param}) stays out of the URL`, () => {
      const filters = createDefaultCardFilters()
      filters[opKey] = '>='
      expect(encode(defaultState({ filters })).has(opParam)).toBe(false)
    })
  }

  // The copies match mode is gated like the comparators above — it only means
  // something alongside a copies value.
  test('a non-default copiesMode is written only alongside a copies value', () => {
    const filters = createDefaultCardFilters()
    filters.copiesMode = 'printing'
    expect(encode(defaultState({ filters })).has('copiesMode')).toBe(false)
    filters.copies = 2
    expect(encode(defaultState({ filters })).get('copiesMode')).toBe('printing')
  })

  test('oracle and art tag selections and their non-default sub-options are written', () => {
    const filters = createDefaultCardFilters()
    filters.oracleTags = ['ramp', 'mana-rock']
    filters.oracleTagMode = 'exclude'
    filters.artTags = ['dragon']
    // artTagMode left at default, so it stays out of the URL.
    const params = encode(defaultState({ filters }))
    expect(params.get('otags')).toBe('ramp,mana-rock')
    expect(params.get('otagMode')).toBe('exclude')
    expect(params.get('atags')).toBe('dragon')
    expect(params.has('atagMode')).toBe(false)
  })

  test('writing onto existing params clears keys that returned to default', () => {
    const params = new URLSearchParams('group=cmc&noLands=1&lists=deck:a')
    writeListViewParams(params, defaultState(), DEFAULTS)
    expect(params.has('group')).toBe(false)
    expect(params.has('noLands')).toBe(false)
    // Foreign keys (e.g. the combined view's list selection) are preserved.
    expect(params.get('lists')).toBe('deck:a')
  })
})

describe('parseListViewParams', () => {
  test('copiesMode is only applied alongside a copies value, and must be a known mode', () => {
    expect(parseListViewParams(new URLSearchParams('copiesMode=printing')).filters).toBeUndefined()
    // 'exact' is a mode of the *other* filters, and deliberately not one here.
    expect(parseListViewParams(new URLSearchParams('copies=2&copiesMode=exact')).filters).toEqual({
      copies: 2,
    })
  })

  test('group=tags and sort=tags are legal tokens and round-trip', () => {
    const params = encode(
      defaultState({ groupBy: 'tags', sortLayers: [{ sortBy: 'tags', reverse: true }] }),
    )
    expect(params.get('group')).toBe('tags')
    expect(params.get('sort')).toBe('-tags')

    const parsed = parseListViewParams(params)
    expect(parsed.groupBy).toBe('tags')
    expect(parsed.sortLayers).toEqual([{ sortBy: 'tags', reverse: true }])
  })

  test('round-trips a fully populated state', () => {
    const filters = createDefaultCardFilters()
    filters.hideLands = true
    filters.hideUnpriced = true
    filters.hideExtras = true
    filters.name = 'bolt'
    filters.colors = ['U', 'R']
    filters.colorMode = 'exact'
    filters.setCodes = ['mkm', 'lea']
    filters.setCodeMode = 'exclude'
    filters.cardTypes = ['instant', 'goblin']
    filters.cardTypeMode = 'exclude'
    filters.oracleTags = ['ramp', 'mana-rock']
    filters.oracleTagMode = 'exclude'
    filters.artTags = ['dragon']
    // artTagMode left at default to verify it stays absent from the round-trip.
    filters.manaValue = 4
    filters.manaValueOp = '<='
    filters.price = 5.25
    filters.priceOp = '>='
    filters.copies = 2
    filters.copiesOp = '>='
    filters.copiesMode = 'printing'
    const state = defaultState({
      viewMode: 'overlap',
      cardSize: 'medium',
      groupBy: 'price',
      sortLayers: [{ sortBy: 'edhrec', reverse: true }],
      reverseGroups: true,
      priceGroupStrategy: 'five',
      filters,
    })

    const parsed = parseListViewParams(encode(state))
    expect(parsed.viewMode).toBe('overlap')
    expect(parsed.cardSize).toBe('medium')
    expect(parsed.groupBy).toBe('price')
    expect(parsed.sortLayers).toEqual([{ sortBy: 'edhrec', reverse: true }])
    expect(parsed.reverseGroups).toBe(true)
    expect(parsed.priceGroupStrategy).toBe('five')
    expect(parsed.filters).toEqual({
      hideLands: true,
      hideUnpriced: true,
      hideExtras: true,
      name: 'bolt',
      colors: ['U', 'R'],
      colorMode: 'exact',
      setCodes: ['mkm', 'lea'],
      setCodeMode: 'exclude',
      cardTypes: ['instant', 'goblin'],
      cardTypeMode: 'exclude',
      oracleTags: ['ramp', 'mana-rock'],
      oracleTagMode: 'exclude',
      artTags: ['dragon'],
      manaValue: 4,
      manaValueOp: '<=',
      price: 5.25,
      priceOp: '>=',
      copies: 2,
      copiesOp: '>=',
      copiesMode: 'printing',
    })
  })

  test('empty params parse to no overrides', () => {
    const parsed = parseListViewParams(new URLSearchParams(''))
    expect(parsed).toEqual({})
  })

  test('invalid enum values are ignored', () => {
    const params = new URLSearchParams(
      'view=banana&group=spaghetti&sort=chaos&bracket=infinite&colorMode=maybe',
    )
    expect(parseListViewParams(params)).toEqual({})
  })

  test('a multi-layer sort round-trips, dropping unknown and duplicate fields', () => {
    // `chaos` is not a sort field and the second `name` is a duplicate — both dropped.
    const parsed = parseListViewParams(new URLSearchParams('sort=name,-price,chaos,name'))
    expect(parsed.sortLayers).toEqual([
      { sortBy: 'name', reverse: false },
      { sortBy: 'price', reverse: true },
    ])
  })

  test('a sort param with no recognized fields yields no sort override', () => {
    expect(
      parseListViewParams(new URLSearchParams('sort=chaos,-nonsense')).sortLayers,
    ).toBeUndefined()
  })

  test('colors are normalized to canonical WUBRG order and deduped', () => {
    const parsed = parseListViewParams(new URLSearchParams('colors=grw'))
    expect(parsed.filters?.colors).toEqual(['W', 'R', 'G'])
  })

  test('non-color letters in the colors param are dropped', () => {
    const parsed = parseListViewParams(new URLSearchParams('colors=xWqU'))
    expect(parsed.filters?.colors).toEqual(['W', 'U'])
    expect(parsed.filters?.colorless).toBeUndefined()
  })

  test("colorless rides in the colors param as 'C', alone or alongside colors", () => {
    const alone = parseListViewParams(new URLSearchParams('colors=C'))
    expect(alone.filters?.colorless).toBe(true)
    expect(alone.filters?.colors).toBeUndefined()

    const mixed = parseListViewParams(new URLSearchParams('colors=CG'))
    expect(mixed.filters?.colorless).toBe(true)
    expect(mixed.filters?.colors).toEqual(['G'])
  })

  // Mana value and copies share one integer parser (parseIntegerParam), so its
  // rejection and zero handling are pinned once via mv rather than re-run per filter.
  test('a non-integer mana value is ignored', () => {
    expect(parseListViewParams(new URLSearchParams('mv=abc')).filters).toBeUndefined()
    expect(parseListViewParams(new URLSearchParams('mv=2.5')).filters).toBeUndefined()
  })

  test('a mana value of 0 parses to 0, not undefined', () => {
    expect(parseListViewParams(new URLSearchParams('mv=0')).filters).toEqual({ manaValue: 0 })
  })

  test('a price with up to two decimals parses; more decimals or junk are ignored', () => {
    expect(parseListViewParams(new URLSearchParams('price=5.25')).filters).toEqual({ price: 5.25 })
    expect(parseListViewParams(new URLSearchParams('price=0')).filters).toEqual({ price: 0 })
    expect(parseListViewParams(new URLSearchParams('price=1.234')).filters).toBeUndefined()
    expect(parseListViewParams(new URLSearchParams('price=abc')).filters).toBeUndefined()
  })

  // Each numeric filter applies its operator only when the value itself parsed.
  for (const { key, opKey, param, opParam, value } of NUMERIC_FILTERS) {
    test(`${opParam} is only applied alongside a valid ${param} value`, () => {
      expect(parseListViewParams(new URLSearchParams(`${opParam}=>=`)).filters).toBeUndefined()
      const result = parseListViewParams(new URLSearchParams(`${param}=${value}&${opParam}=>=`))
      const expected: Partial<CardFilters> = {}
      expected[key] = value
      expected[opKey] = '>='
      expect(result.filters).toEqual(expected)
    })
  }

  test('set and type tokens are lowercased and blanks dropped', () => {
    const parsed = parseListViewParams(new URLSearchParams('sets=MKM,,LEA&types=Instant, ,Goblin'))
    expect(parsed.filters?.setCodes).toEqual(['mkm', 'lea'])
    expect(parsed.filters?.cardTypes).toEqual(['instant', 'goblin'])
  })

  test('setMode parses to the selected mode; invalid values are ignored', () => {
    const parsed = parseListViewParams(new URLSearchParams('sets=mkm&setMode=exclude'))
    expect(parsed.filters?.setCodeMode).toBe('exclude')

    const invalid = parseListViewParams(new URLSearchParams('sets=mkm&setMode=banana'))
    expect(invalid.filters?.setCodeMode).toBeUndefined()
  })

  test('oracle and art tag params parse with their mode sub-option', () => {
    const parsed = parseListViewParams(
      new URLSearchParams('otags=Ramp,Mana-Rock&otagMode=exclude&atags=dragon'),
    )
    expect(parsed.filters?.oracleTags).toEqual(['ramp', 'mana-rock'])
    expect(parsed.filters?.oracleTagMode).toBe('exclude')
    expect(parsed.filters?.artTags).toEqual(['dragon'])
    // Sub-options absent from the URL keep their defaults (omitted from overrides).
    expect(parsed.filters?.artTagMode).toBeUndefined()
  })

  test("'subset' is accepted for colors only, since no other filter has that mode", () => {
    const colors = parseListViewParams(new URLSearchParams('colors=R&colorMode=subset'))
    expect(colors.filters?.colorMode).toBe('subset')

    const types = parseListViewParams(new URLSearchParams('types=goblin&typeMode=subset'))
    expect(types.filters?.cardTypeMode).toBeUndefined()
  })

  test("the shared match mode accepts 'exact' and rejects the removed logic values", () => {
    const parsed = parseListViewParams(new URLSearchParams('types=goblin&typeMode=exact'))
    expect(parsed.filters?.cardTypeMode).toBe('exact')

    // 'and'/'or' were the old any/all logic values and are no longer valid modes.
    const stale = parseListViewParams(new URLSearchParams('types=goblin&typeMode=and'))
    expect(stale.filters?.cardTypeMode).toBeUndefined()
  })
})

describe('hasListViewParams', () => {
  test('detects any recognized list-view key', () => {
    expect(hasListViewParams(new URLSearchParams('group=cmc'))).toBe(true)
    expect(hasListViewParams(new URLSearchParams('noLands=1'))).toBe(true)
  })

  test('ignores foreign keys', () => {
    expect(hasListViewParams(new URLSearchParams('lists=deck:a&all=1'))).toBe(false)
    expect(hasListViewParams(new URLSearchParams(''))).toBe(false)
  })
})

describe('labels param', () => {
  test('written as canonical CSV only when active', () => {
    const state = defaultState()
    state.filters.labels = ['sale', 'trade']
    expect(encode(state).get('labels')).toBe('sale,trade')
    state.filters.labels = []
    expect(encode(state).has('labels')).toBe(false)
  })

  test('non-canonical store order is normalized on write', () => {
    const state = defaultState()
    state.filters.labels = ['trade', 'sale']
    expect(encode(state).get('labels')).toBe('sale,trade')
  })

  test('parses back through parseListViewParams', () => {
    const params = new URLSearchParams('labels=keep')
    expect(parseListViewParams(params).filters?.labels).toEqual(['keep'])
    expect(parseListViewParams(new URLSearchParams('labels=none')).filters?.labels).toEqual([
      'none',
    ])
  })

  test('an illegal combination is ignored whole', () => {
    const params = new URLSearchParams('labels=keep,sale')
    expect(parseListViewParams(params).filters?.labels).toBeUndefined()
  })
})

describe('category filter parameters', () => {
  test('an empty selection writes neither key', () => {
    const params = encode(defaultState())
    expect(params.has('cats')).toBe(false)
    expect(params.has('catMode')).toBe(false)
  })

  test("a selection round-trips with the list's own spelling intact", () => {
    const filters = createDefaultCardFilters()
    filters.cardCategories = ['Ramp', 'Board Wipes']
    const params = encode(defaultState({ filters }))
    expect(params.get('cats')).toBe('Ramp,Board Wipes')
    // The mode at its default stays out of the URL.
    expect(params.has('catMode')).toBe(false)
    expect(parseListViewParams(params).filters?.cardCategories).toEqual(['Ramp', 'Board Wipes'])
  })

  test('a shared link is parsed case-preserving and deduped by fold', () => {
    const parsed = parseListViewParams(new URLSearchParams('cats=Ramp,ramp'))
    expect(parsed.filters?.cardCategories).toEqual(['Ramp'])
  })

  test('a token the category grammar refuses is dropped, the rest apply', () => {
    const parsed = parseListViewParams(new URLSearchParams('cats=b%01ad,Ramp'))
    expect(parsed.filters?.cardCategories).toEqual(['Ramp'])
    expect(parseListViewParams(new URLSearchParams('cats=b%01ad')).filters).toBeUndefined()
  })

  test('the category keys count as list-view parameters', () => {
    expect(hasListViewParams(new URLSearchParams('cats=Ramp'))).toBe(true)
    expect(hasListViewParams(new URLSearchParams('catMode=exclude'))).toBe(true)
  })

  test('a mode with no selection still overrides, exactly as the tag modes do', () => {
    expect(parseListViewParams(new URLSearchParams('catMode=exclude')).filters).toEqual({
      cardCategoryMode: 'exclude',
    })
  })

  test('a non-default mode rides with an active selection', () => {
    const filters = createDefaultCardFilters()
    filters.cardCategories = ['Ramp']
    filters.cardCategoryMode = 'exclude'
    const params = encode(defaultState({ filters }))
    expect(params.get('catMode')).toBe('exclude')
    expect(parseListViewParams(params).filters?.cardCategoryMode).toBe('exclude')
  })

  test('group=category / group=categories / sort=category are legal tokens', () => {
    const params = encode(
      defaultState({ groupBy: 'categories', sortLayers: [{ sortBy: 'category', reverse: false }] }),
    )
    expect(params.get('group')).toBe('categories')
    expect(params.get('sort')).toBe('category')
    const parsed = parseListViewParams(params)
    expect(parsed.groupBy).toBe('categories')
    expect(parsed.sortLayers).toEqual([{ sortBy: 'category', reverse: false }])
    expect(parseListViewParams(new URLSearchParams('group=category')).groupBy).toBe('category')
  })
})

describe('tag filter parameters', () => {
  test('an empty selection writes neither key', () => {
    const params = encode(defaultState())
    expect(params.has('tags')).toBe(false)
    expect(params.has('tagMode')).toBe(false)
  })

  test('a selection round-trips with its spelling and spaces intact', () => {
    const filters = createDefaultCardFilters()
    filters.cardTags = ['Card Draw', 'staple']
    const params = encode(defaultState({ filters }))
    expect(params.get('tags')).toBe('Card Draw,staple')
    // The mode at its default stays out of the URL.
    expect(params.has('tagMode')).toBe(false)
    expect(parseListViewParams(params).filters?.cardTags).toEqual(['Card Draw', 'staple'])
  })

  test('a shared link is case-sensitive: ramp and Ramp are two chips', () => {
    const parsed = parseListViewParams(new URLSearchParams('tags=ramp,Ramp'))
    expect(parsed.filters?.cardTags).toEqual(['ramp', 'Ramp'])
  })

  test('whitespace variants of one tag dedupe', () => {
    const parsed = parseListViewParams(new URLSearchParams('tags=ramp,%20ramp'))
    expect(parsed.filters?.cardTags).toEqual(['ramp'])
  })

  test('a token the tag grammar refuses is dropped, the rest apply', () => {
    const parsed = parseListViewParams(new URLSearchParams('tags=R%26D,ramp'))
    expect(parsed.filters?.cardTags).toEqual(['ramp'])
    expect(parseListViewParams(new URLSearchParams('tags=R%26D')).filters).toBeUndefined()
  })

  test('a leading # is tolerated, as the tag parser does everywhere', () => {
    const parsed = parseListViewParams(new URLSearchParams('tags=%23ramp'))
    expect(parsed.filters?.cardTags).toEqual(['ramp'])
  })

  test('the tag keys count as list-view parameters', () => {
    expect(hasListViewParams(new URLSearchParams('tags=ramp'))).toBe(true)
    expect(hasListViewParams(new URLSearchParams('tagMode=exclude'))).toBe(true)
  })

  test('a mode with no selection still overrides, exactly as the other modes do', () => {
    expect(parseListViewParams(new URLSearchParams('tagMode=exclude')).filters).toEqual({
      cardTagMode: 'exclude',
    })
  })

  test('a non-default mode rides with an active selection', () => {
    const filters = createDefaultCardFilters()
    filters.cardTags = ['ramp']
    filters.cardTagMode = 'exclude'
    const params = encode(defaultState({ filters }))
    expect(params.get('tagMode')).toBe('exclude')
    expect(parseListViewParams(params).filters?.cardTagMode).toBe('exclude')
  })
})

describe('share filter parameters', () => {
  test('default (empty) share filters write none of the five keys', () => {
    const params = encode(defaultState())
    for (const key of ['shared', 'sharedMode', 'sharedMatch', 'notShared', 'notSharedMatch']) {
      expect(params.has(key)).toBe(false)
    }
  })

  test('an active include selection writes its refKeys as CSV', () => {
    const filters = createDefaultCardFilters()
    filters.sharedWith = ['deck:alpha', 'collection:binder']
    const params = encode(defaultState({ filters }))
    expect(params.get('shared')).toBe('deck:alpha,collection:binder')
    // Mode and match left at their defaults stay out of the URL.
    expect(params.has('sharedMode')).toBe(false)
    expect(params.has('sharedMatch')).toBe(false)
  })

  test('non-default mode and match ride with an active include selection', () => {
    const filters = createDefaultCardFilters()
    filters.sharedWith = ['deck:alpha']
    filters.sharedWithMode = 'all'
    filters.sharedWithMatch = 'printing'
    const params = encode(defaultState({ filters }))
    expect(params.get('sharedMode')).toBe('all')
    expect(params.get('sharedMatch')).toBe('printing')
  })

  test('mode and match alone (no selection) stay out of the URL', () => {
    const filters = createDefaultCardFilters()
    filters.sharedWithMode = 'all'
    filters.sharedWithMatch = 'printing'
    filters.notSharedWithMatch = 'printing'
    expect(encode(defaultState({ filters })).toString()).toBe('')
  })

  test('an active exclude selection writes its keys, with match only when non-default', () => {
    const filters = createDefaultCardFilters()
    filters.notSharedWith = ['wanted:someday']
    expect(encode(defaultState({ filters })).get('notShared')).toBe('wanted:someday')
    expect(encode(defaultState({ filters })).has('notSharedMatch')).toBe(false)

    filters.notSharedWithMatch = 'printing'
    expect(encode(defaultState({ filters })).get('notSharedMatch')).toBe('printing')
  })

  test('clearing the selections deletes previously written keys', () => {
    const params = new URLSearchParams(
      'shared=deck:alpha&sharedMode=all&sharedMatch=printing&notShared=deck:beta&notSharedMatch=printing',
    )
    writeListViewParams(params, defaultState(), DEFAULTS)
    expect(params.toString()).toBe('')
  })

  test('round-trips a fully populated share state', () => {
    const filters = createDefaultCardFilters()
    filters.sharedWith = ['deck:alpha', 'collection:binder']
    filters.sharedWithMode = 'all'
    filters.sharedWithMatch = 'printing'
    filters.notSharedWith = ['wanted:someday']
    filters.notSharedWithMatch = 'printing'
    const parsed = parseListViewParams(encode(defaultState({ filters })))
    expect(parsed.filters).toEqual({
      sharedWith: ['deck:alpha', 'collection:binder'],
      sharedWithMode: 'all',
      sharedWithMatch: 'printing',
      notSharedWith: ['wanted:someday'],
      notSharedWithMatch: 'printing',
    })
  })

  test('garbage tokens are dropped; a param with none usable is ignored whole', () => {
    const parsed = parseListViewParams(
      new URLSearchParams('shared=nope,deck:,:x,,deck:alpha,deck:alpha'),
    )
    expect(parsed.filters?.sharedWith).toEqual(['deck:alpha'])

    expect(parseListViewParams(new URLSearchParams('shared=nope,:x')).filters).toBeUndefined()
  })

  test('unknown mode and match values are ignored, keeping the selection', () => {
    const parsed = parseListViewParams(
      new URLSearchParams('shared=deck:alpha&sharedMode=weird&sharedMatch=banana'),
    )
    expect(parsed.filters).toEqual({ sharedWith: ['deck:alpha'] })
  })

  test('mode and match params without their list param are ignored', () => {
    expect(
      parseListViewParams(new URLSearchParams('sharedMode=all&sharedMatch=printing')).filters,
    ).toBeUndefined()
    expect(
      parseListViewParams(new URLSearchParams('notSharedMatch=printing')).filters,
    ).toBeUndefined()
  })

  test('notSharedMatch applies to the exclude row only, never sharedWithMatch', () => {
    const parsed = parseListViewParams(
      new URLSearchParams('notShared=deck:a&notSharedMatch=printing'),
    )
    // toEqual pins the whole shape: sharedWithMatch must stay absent.
    expect(parsed.filters).toEqual({
      notSharedWith: ['deck:a'],
      notSharedWithMatch: 'printing',
    })
  })

  test('sharedMatch applies to the include row only, never notSharedWithMatch', () => {
    const parsed = parseListViewParams(new URLSearchParams('shared=deck:a&sharedMatch=printing'))
    expect(parsed.filters).toEqual({
      sharedWith: ['deck:a'],
      sharedWithMatch: 'printing',
    })
  })

  test('a token in both params survives only in notSharedWith (exclusion wins)', () => {
    const parsed = parseListViewParams(
      new URLSearchParams('shared=deck:alpha,deck:beta&notShared=deck:alpha'),
    )
    expect(parsed.filters?.sharedWith).toEqual(['deck:beta'])
    expect(parsed.filters?.notSharedWith).toEqual(['deck:alpha'])
  })

  test('an include selection fully swallowed by the exclusion is dropped, mode with it', () => {
    const parsed = parseListViewParams(
      new URLSearchParams('shared=deck:alpha&sharedMode=all&notShared=deck:alpha'),
    )
    expect(parsed.filters).toEqual({ notSharedWith: ['deck:alpha'] })
  })

  test('hasListViewParams recognizes the share keys', () => {
    expect(hasListViewParams(new URLSearchParams('shared=deck:alpha'))).toBe(true)
    expect(hasListViewParams(new URLSearchParams('notShared=deck:alpha'))).toBe(true)
  })
})

describe('withLabelsParam', () => {
  test('appends the normalized filter, picking the right joiner', () => {
    expect(withLabelsParam('#/combined?all=collection', ['trade', 'sale'])).toBe(
      '#/combined?all=collection&labels=sale,trade',
    )
    expect(withLabelsParam('#/collection/binder', ['keep'])).toBe('#/collection/binder?labels=keep')
  })

  test('leaves the href alone for an empty or illegal selection', () => {
    expect(withLabelsParam('#/combined?all=collection', [])).toBe('#/combined?all=collection')
    expect(withLabelsParam('#/combined?all=collection', ['keep', 'sale'])).toBe(
      '#/combined?all=collection',
    )
  })
})

describe('price source parameter', () => {
  test('an absent (non-explicit) source stays out of the URL', () => {
    expect(encode(defaultState()).has('prices')).toBe(false)
  })

  test('an explicit source is written verbatim and parsed back', () => {
    const params = encode(defaultState({ priceSource: 'cardkingdom' }))
    expect(params.get('prices')).toBe('cardkingdom')
    expect(parseListViewParams(params).priceSource).toBe('cardkingdom')
    // An explicit TCGplayer pick is shareable too: inside a sell=1 link it is
    // what pins "compare vs market" against the courtesy Card Kingdom default.
    expect(encode(defaultState({ priceSource: 'tcgplayer' })).get('prices')).toBe('tcgplayer')
  })

  test('any store is shareable, and carries its currency with it; an unknown one is not', () => {
    // A link to a Cardmarket view opens the recipient in EUR.
    expect(parseListViewParams(new URLSearchParams('prices=cardmarket')).priceSource).toBe(
      'cardmarket',
    )
    expect(parseListViewParams(new URLSearchParams('prices=ebay')).priceSource).toBeUndefined()
  })
})

describe('sell mode parameters', () => {
  test('writes sell and buyer only while sell mode is on', () => {
    expect(encode(defaultState()).has('sell')).toBe(false)
    expect(encode(defaultState()).has('buyer')).toBe(false)

    const params = encode(defaultState({ sellMode: true }))
    expect(params.get('sell')).toBe('1')
    // The buyer only means something alongside sell mode, so it rides with it.
    expect(params.get('buyer')).toBe('cardkingdom')
  })

  test('round-trips the buylist filter in canonical order', () => {
    const params = encode(
      defaultState({
        sellMode: true,
        filters: { ...createDefaultCardFilters(), onBuylist: ['off', 'on'] },
      }),
    )
    expect(params.get('buylist')).toBe('on,off')
    expect(parseListViewParams(params).filters?.onBuylist).toEqual(['on', 'off'])
  })

  test('omits the buylist filter when sell mode is off, since its chips are hidden', () => {
    // Writing it would bake a filter into a shared link that the recipient's
    // toolbar offers no way to see or clear.
    const params = encode(
      defaultState({ filters: { ...createDefaultCardFilters(), onBuylist: ['on'] } }),
    )
    expect(params.has('buylist')).toBe(false)
  })

  test('parses the sell-mode toggle and buyer back', () => {
    const parsed = parseListViewParams(new URLSearchParams('sell=1&buyer=cardkingdom'))
    expect(parsed).toMatchObject({ sellMode: true, buyer: 'cardkingdom' })
  })

  test('ignores an unknown buyer rather than adopting it', () => {
    expect(parseListViewParams(new URLSearchParams('buyer=tcgplayer')).buyer).toBeUndefined()
  })

  test('round-trips the buylist price filter, gated on sell mode', () => {
    const filters = {
      ...createDefaultCardFilters(),
      buylistPrice: 2.5,
      buylistPriceOp: '>=' as const,
    }
    const params = encode(defaultState({ sellMode: true, filters }))
    expect(params.get('buyPrice')).toBe('2.5')
    expect(params.get('buyPriceOp')).toBe('>=')
    expect(parseListViewParams(params).filters).toMatchObject({
      buylistPrice: 2.5,
      buylistPriceOp: '>=',
    })

    // Hidden control, so it must not ride along in a link.
    expect(encode(defaultState({ filters })).has('buyPrice')).toBe(false)
  })

  test('omits the default comparator, like the retail price filter', () => {
    const params = encode(
      defaultState({
        sellMode: true,
        filters: { ...createDefaultCardFilters(), buylistPrice: 1 },
      }),
    )
    expect(params.get('buyPrice')).toBe('1')
    expect(params.has('buyPriceOp')).toBe(false)
  })

  test('a comparator with no threshold neither writes nor applies', () => {
    const params = encode(
      defaultState({
        sellMode: true,
        filters: { ...createDefaultCardFilters(), buylistPriceOp: '>=' },
      }),
    )
    expect(params.has('buyPriceOp')).toBe(false)
    // Parse side: a lone comparator must not become an active filter.
    expect(parseListViewParams(new URLSearchParams('buyPriceOp=>=')).filters).toBeUndefined()
  })

  test('accepts the buylist group-by and sort-by values', () => {
    const parsed = parseListViewParams(
      new URLSearchParams('group=buylist-price&sort=-buylist-price,buylist-spread'),
    )
    expect(parsed.groupBy).toBe('buylist-price')
    expect(parsed.sortLayers).toEqual([
      { sortBy: 'buylist-price', reverse: true },
      { sortBy: 'buylist-spread', reverse: false },
    ])
  })

  test('hasListViewParams recognizes the sell-mode keys', () => {
    expect(hasListViewParams(new URLSearchParams('sell=1'))).toBe(true)
    expect(hasListViewParams(new URLSearchParams('buylist=on'))).toBe(true)
  })
})

describe('readUrlSession', () => {
  test('reads sell mode, its buyer and the price store', () => {
    expect(readUrlSession('sell=1&buyer=cardkingdom&prices=cardmarket&view=list')).toEqual({
      sellMode: true,
      buyer: 'cardkingdom',
      priceSource: 'cardmarket',
    })
  })

  test('is empty for a query that names none of them', () => {
    expect(readUrlSession('view=list&sort=name')).toEqual({})
    expect(readUrlSession('')).toEqual({})
  })

  test('leaves out a value it cannot read', () => {
    expect(readUrlSession('sell=yes&buyer=nobody&prices=nowhere')).toEqual({})
  })
})

describe('listViewOverridesOf', () => {
  test('is undefined for a query without list-view keys', () => {
    expect(listViewOverridesOf('')).toBeUndefined()
    expect(listViewOverridesOf(`${TRADE_PARAMS.leftCollection}=1&locale=fr`)).toBeUndefined()
  })

  test('is the state as written, foreign keys ignored', () => {
    expect(listViewOverridesOf('view=list&group=printing&locale=fr')).toEqual({
      viewMode: 'list',
      groupBy: 'printing',
    })
  })
})

describe('carriesListView', () => {
  test.each<[string, boolean]>([
    ['', false],
    ['view=list', true],
    ['group=printing', true],
    ['labels=keep', true],
    // Session keys alone name no view of the page's own.
    ['prices=cardmarket&sell=1&buyer=cardkingdom', false],
    ['prices=cardmarket&view=list', true],
    // A foreign key is no list-view state.
    ['locale=fr', false],
    // A value the parser cannot read is no state: the key alone names no view.
    ['group=banana', false],
  ])('%p: %p', (query, expected) => {
    expect(carriesListView(query)).toBe(expected)
  })
})

describe('namesListView', () => {
  test('a list route whose query names a view', () => {
    const arrival = {
      hash: '#/deck/a?view=list',
      route: routeOf('#/deck/a?view=list'),
      query: 'view=list',
    }
    expect(namesListView(arrival)).toBe(true)
  })

  test('a route that takes no list-view state names none, whatever its query', () => {
    const arrival = {
      hash: '#/trade?view=list',
      route: routeOf('#/trade?view=list'),
      query: 'view=list',
    }
    expect(namesListView(arrival)).toBe(false)
  })
})

describe('linkSession', () => {
  test("a list route's link asks for its session keys", () => {
    const hash = '#/collection/binder?prices=cardmarket&sell=1&view=list'
    expect(linkSession({ hash, route: routeOf(hash), query: hashQuery(hash) })).toEqual({
      priceSource: 'cardmarket',
      sellMode: true,
    })
  })

  test('a route that is no list view applies nothing', () => {
    const hash = '#/find?prices=cardmarket&sell=1'
    expect(linkSession({ hash, route: routeOf(hash), query: hashQuery(hash) })).toEqual({})
  })
})

describe('listViewQuery', () => {
  test('is the list-view parameters alone, a default state empty', () => {
    expect(listViewQuery(defaultState({ viewMode: 'list' }), DEFAULTS)).toBe('view=list')
    expect(listViewQuery(defaultState(), DEFAULTS)).toBe('')
  })

  test('two spellings of one view give one string', () => {
    const labelled = (labels: CardFilters['labels']): ListViewState =>
      defaultState({ filters: { ...createDefaultCardFilters(), labels } })
    expect(listViewQuery(labelled(['sale', 'trade']), DEFAULTS)).toBe(
      listViewQuery(labelled(['trade', 'sale']), DEFAULTS),
    )
  })
})

describe('withListViewQuery', () => {
  test('replaces every list-view key and keeps the path and foreign keys', () => {
    const full = `#/deck/alpha?locale=fr&${listViewQuery(
      defaultState({
        viewMode: 'list',
        cardSize: 'small',
        groupBy: 'cmc',
        reverseGroups: true,
        priceGroupStrategy: 'five',
        sellMode: true,
        filters: {
          ...createDefaultCardFilters(),
          name: 'bolt',
          hideLands: true,
          onBuylist: ['on'],
        },
      }),
      DEFAULTS,
    )}`
    expect(withListViewQuery(full, '')).toBe('#/deck/alpha?locale=fr')
    expect(withListViewQuery(full, 'view=list')).toBe('#/deck/alpha?locale=fr&view=list')
  })

  test('an empty view leaves a bare hash', () => {
    expect(withListViewQuery('#/collection/binder?view=list', '')).toBe('#/collection/binder')
    expect(withListViewQuery('#/collection/binder', '')).toBe('#/collection/binder')
  })

  test('writes what writeListViewParams writes onto the hash’s own query', () => {
    const hash = '#/collection/binder?view=list&locale=fr&group=cmc'
    const state = defaultState({ cardSize: 'small', groupBy: 'price' })
    const params = new URLSearchParams(hashQuery(hash))
    writeListViewParams(params, state, DEFAULTS)
    expect(withListViewQuery(hash, listViewQuery(state, DEFAULTS))).toBe(
      `#/collection/binder?${params.toString()}`,
    )
  })
})
