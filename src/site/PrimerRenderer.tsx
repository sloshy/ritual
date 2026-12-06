import { dynamic, type ComponentProps, type JSX } from '@solidjs/web'
import { createMemo, For, Match, Switch, type Component } from 'solid-js'
import type { ScryfallCard } from '../scryfall/types'
import type { PrimerHeading } from '../list/primer-parser'
import { useT } from '../ui/i18n'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type PrimerRendererProps = {
  primerMarkdown: string
  cards: Record<string, ScryfallCard | null>
  onOpenModal: (cardName: string) => void
}

// ---------------------------------------------------------------------------
// Heading ID generation (must match primer-parser.ts logic)
// ---------------------------------------------------------------------------

function headingId(text: string): string {
  return text
    .replace(/\*+/g, '')
    .replace(/\[\[[^\]]*\]\]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
}

// ---------------------------------------------------------------------------
// Heading lines
// ---------------------------------------------------------------------------

/** A primer heading line: its level (2 to 6) and its text. */
type PrimerHeadingLine = { readonly level: 2 | 3 | 4 | 5 | 6; readonly text: string }

/** The heading levels a primer has, `##` to `######`. */
const HEADING_LEVELS = [2, 3, 4, 5, 6] as const

/**
 * The heading `line` is, or null: two to six hashes, whitespace, then text.
 * Hashes with nothing after them are not a heading: the line reads as text.
 */
export function headingOf(line: string): PrimerHeadingLine | null {
  const match = line.match(/^(#{2,6})\s+(.*)$/)
  if (!match) return null
  const text = match[2]!.trim()
  const level = HEADING_LEVELS.find((candidate) => candidate === match[1]!.length)
  return text === '' || level === undefined ? null : { level, text }
}

// ---------------------------------------------------------------------------
// Heading elements
// ---------------------------------------------------------------------------

/** A primer heading element. */
type PrimerHeadingTag = Component<ComponentProps<'h2'>>

/**
 * The heading element per Markdown level (`##` to `######`). A tag name held
 * in a variable is not a component, so each level is one through `dynamic`,
 * static: the name never changes, and nothing reactive is created.
 */
const PRIMER_HEADING_TAGS: Readonly<Record<PrimerHeadingLine['level'], PrimerHeadingTag>> = {
  2: dynamic(() => 'h2', { static: true }),
  3: dynamic(() => 'h3', { static: true }),
  4: dynamic(() => 'h4', { static: true }),
  5: dynamic(() => 'h5', { static: true }),
  6: dynamic(() => 'h6', { static: true }),
}

// ---------------------------------------------------------------------------
// TOC extraction
// ---------------------------------------------------------------------------

export function buildToc(markdown: string): PrimerHeading[] {
  const headings: PrimerHeading[] = []
  for (const line of markdown.split('\n')) {
    const heading = headingOf(line)
    if (heading) {
      const { level, text } = heading
      headings.push({ id: headingId(text), text, level })
    }
  }
  return headings
}

// ---------------------------------------------------------------------------
// Inline content renderer
//
// Handles: **bold**, *italic*, [[youtube:id]] embeds, [[Card Name]] links,
// and plain text — all within a single line of text.
// ---------------------------------------------------------------------------

type InlineProps = {
  text: string
  cards: Record<string, ScryfallCard | null>
  onOpenModal: (cardName: string) => void
}

/** One piece of a primer line: plain text, emphasis, a card link or an embed. */
type InlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'italic'; text: string }
  | { kind: 'card'; name: string }
  | { kind: 'youtube'; videoId: string }

/** Split one line of primer text into its inline tokens. */
function tokenizeInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = []
  const tokenRe = /(\[\[[^\]]+\]\]|\*\*[^*]+\*\*|\*[^*]+\*)/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  const pushText = (str: string) => {
    if (str) tokens.push({ kind: 'text', text: str })
  }

  while ((match = tokenRe.exec(text)) !== null) {
    pushText(text.slice(lastIndex, match.index))
    const token = match[0]

    if (token.startsWith('[[youtube:')) {
      tokens.push({ kind: 'youtube', videoId: token.slice('[[youtube:'.length, -2).trim() })
    } else if (token.startsWith('[[')) {
      tokens.push({ kind: 'card', name: token.slice(2, -2).trim() })
    } else if (token.startsWith('**')) {
      tokens.push({ kind: 'bold', text: token.slice(2, -2) })
    } else if (token.startsWith('*')) {
      tokens.push({ kind: 'italic', text: token.slice(1, -1) })
    } else {
      pushText(token)
    }

    lastIndex = match.index + token.length
  }

  pushText(text.slice(lastIndex))
  return tokens
}

// Component (not a plain function) so Solid establishes a rendering boundary per segment.
// The memo holds plain tokens, never DOM: only a change to the text rebuilds the
// segment's nodes, and a card link reads `props.cards` where it is used, so a
// change to the cards record restyles a link without reloading an embedded video.
const InlineContent: Component<InlineProps> = (props) => {
  const t = useT()
  const tokens = createMemo(() => tokenizeInline(props.text))
  return (
    <For each={tokens()}>
      {(token) => (
        <Switch>
          <Match when={token.kind === 'text' ? token : undefined}>
            {(part) => <>{part().text}</>}
          </Match>
          <Match when={token.kind === 'bold' ? token : undefined}>
            {(part) => <strong>{part().text}</strong>}
          </Match>
          <Match when={token.kind === 'italic' ? token : undefined}>
            {(part) => <em>{part().text}</em>}
          </Match>
          <Match when={token.kind === 'youtube' ? token : undefined}>
            {(part) => (
              <div class="primer-youtube">
                <iframe
                  src={`https://www.youtube.com/embed/${part().videoId}`}
                  title={t('site.primer.youtubeTitle')}
                  allowfullscreen
                  // i18n-exempt: a Permissions Policy feature list (browser feature tokens), not prose
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                />
              </div>
            )}
          </Match>
          <Match when={token.kind === 'card' ? token : undefined}>
            {(part) => (
              <PrimerCardLink
                name={part().name}
                cards={props.cards}
                onOpenModal={props.onOpenModal}
              />
            )}
          </Match>
        </Switch>
      )}
    </For>
  )
}

type PrimerCardLinkProps = {
  /** The card name as the primer spells it. */
  name: string
  cards: Record<string, ScryfallCard | null>
  onOpenModal: (cardName: string) => void
}

/** A `[[Card Name]]` link, matched case-insensitively against the primer's cards. */
const PrimerCardLink: Component<PrimerCardLinkProps> = (props) => {
  const t = useT()
  const cardKey = (): string | undefined =>
    Object.keys(props.cards).find((k) => k.toLowerCase() === props.name.toLowerCase())
  const open = (): void => props.onOpenModal(cardKey() ?? props.name)
  return (
    <span
      class={[
        'primer-card-link',
        cardKey() ? 'primer-card-link--found' : 'primer-card-link--missing',
      ]}
      role="button"
      aria-label={t('site.primer.openCard', { name: props.name })}
      tabindex={0}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          open()
        }
      }}
    >
      {props.name}
    </span>
  )
}

// ---------------------------------------------------------------------------
// Block-level renderer
//
// Processes the Markdown into blocks: headings, bullet lists, and paragraphs.
// ---------------------------------------------------------------------------

type BlockProps = {
  markdown: string
  cards: Record<string, ScryfallCard | null>
  onOpenModal: (cardName: string) => void
}

// Component (not a plain function) so Solid establishes a rendering boundary.
// Keys use the starting line index of each block for stable identity across edits.
const BlockContent: Component<BlockProps> = (props) => {
  const blocks = createMemo(() => {
    const blocks: JSX.Element[] = []
    const lines = props.markdown.split('\n')
    let i = 0

    while (i < lines.length) {
      const line = lines[i]!

      // Blank line — skip
      if (line.trim() === '') {
        i++
        continue
      }

      // Heading
      const heading = headingOf(line)
      if (heading) {
        const { level, text } = heading
        const Heading = PRIMER_HEADING_TAGS[level]
        blocks.push(
          <Heading id={headingId(text)} class={['primer-heading', `primer-h${level}`]}>
            <InlineContent text={text} cards={props.cards} onOpenModal={props.onOpenModal} />
          </Heading>,
        )
        i++
        continue
      }

      // Bullet list — collect consecutive list items
      if (line.match(/^[*-]\s+/)) {
        const items: JSX.Element[] = []
        while (i < lines.length && lines[i]!.match(/^[*-]\s+/)) {
          const itemText = lines[i]!.replace(/^[*-]\s+/, '')
          items.push(
            <li>
              <InlineContent text={itemText} cards={props.cards} onOpenModal={props.onOpenModal} />
            </li>,
          )
          i++
        }
        blocks.push(<ul class="primer-list">{items}</ul>)
        continue
      }

      // Paragraph — collect consecutive non-blank, non-heading, non-list lines
      const paraLines: string[] = []
      while (
        i < lines.length &&
        lines[i]!.trim() !== '' &&
        headingOf(lines[i]!) === null &&
        !lines[i]!.match(/^[*-]\s+/)
      ) {
        paraLines.push(lines[i]!)
        i++
      }

      if (paraLines.length > 0) {
        // Join lines and render inline
        const paraText = paraLines.join(' ')
        blocks.push(
          <p class="primer-paragraph">
            <InlineContent text={paraText} cards={props.cards} onOpenModal={props.onOpenModal} />
          </p>,
        )
      }
    }

    return blocks
  })
  return <>{blocks()}</>
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export const PrimerRenderer: Component<PrimerRendererProps> = (props) => {
  return (
    <div class="primer-content">
      <BlockContent
        markdown={props.primerMarkdown}
        cards={props.cards}
        onOpenModal={props.onOpenModal}
      />
    </div>
  )
}
