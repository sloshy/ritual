import { unreadableMessages } from '../../list/unreadable-content'
import { computeHash } from '../../changes/content-hash'
import { collectDeckCardIds } from '../../card/card-id'
import { parseNumberedDeck, unnumberedLines } from '../../list/numbered-lines'
import { deckFrontMatterFromText } from '../../list/deck-file'
import { apiHandler } from '../utils'
import { getDecksDir } from '../../config/ritual-config'
import { addChangelogCardNames, fetchSymbolMap, loadDeckCardData } from './card-data-loader'
import { resolveDeckFile } from './list-file'
import { listArtRecord } from './art'
import { listCategories, withEntryCategories } from './categories'
import { deckCardNameSet } from '../../list/card-names'
import { isEmptyCardCategoriesRecord } from '../../list/card-categories-sidecar'
import type { CardCategoriesRecord } from '../../list/card-categories-sidecar'
import type { DeckData } from '../../list/deck'
import { effectiveLabels, type CardLabel } from '../../card/card-labels'
import { readListLoadRequest, stampLoadBody } from './list-load'
import { filterDeck, isNarrowedLoad, toCountParams } from './list-load-params'
import { countDeck } from '../../list/list-counts'
import type {
  DeckCardsLoadResult,
  DeckFullLoadResult,
  DeckLoadData,
  ListSummaryLoadResult,
} from './load-results'
import { diskFiles } from '../../save/files'

/**
 * Attach each card's own categories, resolved by name from the list's sidecar,
 * and its effective labels against the deck's default.
 *
 * The widening is the load body's ({@link DeckLoadData}), never the engine
 * deck's: categories are keyed by card name and are never on a card line. Only
 * the section/card traversal lives here — the per-card rule (no key at all when
 * the card has none) is {@link withEntryCategories}'.
 */
function withDeckLoadFields(
  deck: DeckData,
  record: CardCategoriesRecord,
  listLabels: readonly CardLabel[] | undefined,
): DeckLoadData {
  const noCategories = isEmptyCardCategoriesRecord(record)
  return {
    ...deck,
    sections: deck.sections.map((section) => ({
      ...section,
      cards: section.cards.map((card) => ({
        ...(noCategories ? card : withEntryCategories(card, record)),
        // Resolved here, once, so no client re-implements how a line's own
        // labels adjust the deck default.
        effectiveLabels: effectiveLabels(card.labels, listLabels),
      })),
    })),
  }
}

/**
 * `GET /api/deck/:slug` — a deck, at the depth `?view=` asks for.
 *
 * - `full` (default) is the editor's payload: the deck plus every card, printing,
 *   price map, and the mana-symbol map.
 * - `cards` returns the deck lines and front matter only, skipping all of that.
 * - `summary` returns counts only.
 *
 * `section`, `nameContains`, `limit`, and `offset` filter the lines in every
 * view; `totalCount` reports how many matched before paging. In `full` the card
 * data is loaded for the filtered names only, so a narrow filter is cheap there
 * too. A summary's counts describe the whole filtered set — paging is ignored
 * there, so `?view=summary&limit=5` still reports the real totals.
 *
 * A narrowed body — in any view, summary included — is marked `partial` and
 * carries **no** `contentHash`, so it cannot be handed back to the save route as
 * if it were the whole list.
 */
export function handleDeckLoad(req: Request): Promise<Response> {
  return apiHandler(async () => {
    const prologue = await readListLoadRequest(req, getDecksDir(), 'deck', resolveDeckFile)
    if (!prologue.ok) return prologue.response
    const { slug, filePath, params } = prologue.value

    // Read once: the hash, the deck and its front matter all describe this one
    // reading of the file, so a concurrent write cannot pair one version's hash
    // with another's lines.
    const rawContent = await Bun.file(filePath).text()
    // A line without an `&N` is answered with the one the save will give it.
    const parsed = await parseNumberedDeck(diskFiles, filePath, rawContent)
    const loaded = parsed.deck
    // Fenced code blocks join the parse warnings: the save routes refuse a
    // baseline carrying either, so a load must report both.
    const warnings = unreadableMessages(parsed)
    const frontMatter = deckFrontMatterFromText(rawContent)
    // Hashed from the content itself, never read from (or persisted to) the
    // .sha256 sidecar: a load must not stamp a hand-edited file Ritual-clean,
    // and a stale sidecar must not hand the client a hash the save-side
    // validation would reject.
    const contentHash = computeHash(rawContent)

    if (params.view === 'summary') {
      // Counted over the filtered-but-unpaged deck: a count that shrank with the
      // page size would tell a paging client nothing it could page against.
      const { deck: counted } = filterDeck(loaded, toCountParams(params))
      const summary: ListSummaryLoadResult = {
        success: true,
        slug,
        view: 'summary',
        counts: countDeck(counted),
        warnings,
      }
      return Response.json(stampLoadBody(summary, isNarrowedLoad(params), contentHash))
    }

    const { deck, totalCount } = filterDeck(loaded, params)
    const partial = isNarrowedLoad(params)
    // Spread onto the body, never merged into `warnings`: an unreadable art
    // sidecar is display metadata gone wrong, not a line the save would eat.
    const art = await listArtRecord(filePath, {
      cardIds: deck.sections.flatMap((section) => section.cards.map((card) => card.cardId)),
      // The unfiltered deck: an orphan is an id no line in the whole file
      // carries, which a filtered page cannot answer on its own.
      knownCardIds: new Set(collectDeckCardIds(loaded)),
    })
    // Spread onto the body, never merged into `warnings`: a categories sidecar is
    // list metadata, not a line the save would eat.
    const categories = await listCategories(filePath, {
      cardNames: deckCardNameSet(loaded),
      parsedLosslessly: warnings.length === 0,
    })
    const unnumbered = unnumberedLines(
      rawContent,
      'deck',
      deck.sections.flatMap((section) => section.cards.map((card) => card.cardId)),
    )
    const deckWithCategories = withDeckLoadFields(deck, categories.record, frontMatter.labels)

    if (params.view === 'cards') {
      // Front matter travels with the cards view: it is part of what a client
      // reading the deck sees (cover, labels, sync stamps).
      const body: DeckCardsLoadResult = {
        success: true,
        slug,
        view: 'cards',
        deck: deckWithCategories,
        frontMatter,
        labels: frontMatter.labels,
        image: frontMatter.image,
        totalCount,
        warnings,
        ...art,
        ...categories.body,
        ...(unnumbered === undefined ? {} : { unnumbered }),
      }
      return Response.json(stampLoadBody(body, partial, contentHash))
    }

    // Collect unique card names
    const cardNames = new Set<string>()
    for (const section of deck.sections) {
      for (const card of section.cards) {
        cardNames.add(card.name)
      }
    }

    await addChangelogCardNames(filePath, cardNames)

    // Spread whole: `DeckFullLoadResult` extends the loader's result, so a field
    // added there (the Card Kingdom picks) reaches the client without a second
    // edit here — and cannot be silently dropped by a stale destructure.
    const cardData = await loadDeckCardData(cardNames)
    const symbolMap = await fetchSymbolMap()

    const body: DeckFullLoadResult = {
      success: true,
      view: 'full',
      deck: deckWithCategories,
      totalCount,
      ...cardData,
      symbolMap,
      frontMatter,
      labels: frontMatter.labels,
      image: frontMatter.image,
      slug,
      warnings,
      ...art,
      ...categories.body,
      ...(unnumbered === undefined ? {} : { unnumbered }),
    }
    return Response.json(stampLoadBody(body, partial, contentHash))
  })
}
