import type { Component } from 'solid-js'
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import { useT } from '../ui/i18n'

export type TagsInputScan = {
  /** Completed tags to commit (canonical internal form). */
  tags: string[]
  /** The trailing token still being typed, kept verbatim as the new draft. */
  remainder: string
}

/**
 * The one split every single-separator vocabulary row shares: everything before
 * the *last* `separator` is committed through `commit` (which owns the row's
 * grammar — what a token may be, how duplicates fold), and everything after it
 * is the draft still being typed. With no separator in the field nothing
 * commits and the whole value stays the draft. The quoted, whitespace-splitting
 * card-type grammar is deliberately not built on this.
 */
export function scanSeparatedTokens(
  value: string,
  separator: string,
  commit: (head: string) => string[],
): TagsInputScan {
  const last = value.lastIndexOf(separator)
  if (last === -1) return { tags: [], remainder: value }
  return { tags: commit(value.slice(0, last)), remainder: value.slice(last + separator.length) }
}

export type TagsInputProps = {
  /** Currently selected values, in canonical internal form (e.g. lowercase). */
  selected: string[]
  /** All values available for autocomplete, in the same canonical form. */
  options: string[]
  onChange: (values: string[]) => void
  /** id applied to the text input, so a `<label for>` can target it. */
  inputId: string
  /** Placeholder shown while nothing is selected. */
  placeholder: string
  /** aria-label for the suggestions listbox. */
  suggestionsLabel: string
  /** Render a stored value for display in chips and suggestions. */
  format: (value: string) => string
  /** Derive the autocomplete query from the current draft text. */
  query: (draft: string) => string
  /** Whether an option matches the (already-normalized) query. */
  matches: (option: string, query: string) => boolean
  /** Split a raw input value into completed tags plus a trailing draft remainder. */
  scan: (value: string) => TagsInputScan
  /** Fully parse the draft into tags when committing without a highlighted suggestion. */
  parse: (value: string) => string[]
  /**
   * Keep the typed draft in the field when Enter's `parse` resolves it to
   * nothing, instead of clearing it. The share filter rows opt in: their drafts
   * are whole list names resolved only on commit, so wiping an unresolved
   * draft would silently discard the user's typing. Default (unset) keeps the
   * historical clear-on-Enter behavior for the token-style filters.
   */
  keepUnresolvedDraft?: boolean
  /**
   * Membership key for "already selected": the suggestion filter and
   * `addValues` compare by this instead of raw equality. Defaults to identity,
   * which is right for the lowercase token filters; the categories row passes
   * `foldCardCategory`, whose values keep their case.
   */
  key?: (value: string) => string
}

/**
 * A tag input with autocomplete shared by the set-code and card-type filters. Tags
 * commit as you type (per the injected `scan`), the suggestion list is navigable with
 * the arrow keys, and Enter either accepts the highlighted suggestion or — when none is
 * highlighted — commits the typed text via the injected `parse`.
 */
export const TagsInput: Component<TagsInputProps> = (props) => {
  const t = useT()
  const [draft, setDraft] = createSignal('')
  const [focused, setFocused] = createSignal(false)
  // Keyed by option value rather than list index: <For> does not re-run ref
  // callbacks for surviving rows when the list shrinks, so index-based refs go stale.
  const itemRefs = new Map<string, HTMLButtonElement>()

  const keyOf = (value: string): string => (props.key ?? ((v: string) => v))(value)

  const suggestions = createMemo(() => {
    const query = props.query(draft())
    const selected = new Set(props.selected.map(keyOf))
    return props.options.filter(
      (option) => !selected.has(keyOf(option)) && props.matches(option, query),
    )
  })

  // The highlight resets whenever the suggestion set changes, so Enter defaults to
  // committing the typed text until the user arrows into the list.
  const [activeIndex, setActiveIndex] = createSignal(() => {
    suggestions()
    return -1
  })

  // Keep the highlighted suggestion scrolled into view as it moves.
  createEffect(
    () => suggestions()[activeIndex()],
    (option) => {
      if (option !== undefined) itemRefs.get(option)?.scrollIntoView({ block: 'nearest' })
    },
  )

  const addValues = (values: string[]) => {
    if (values.length === 0) return
    const merged = [...props.selected]
    const seen = new Set(merged.map(keyOf))
    for (const value of values) {
      const key = keyOf(value)
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(value)
    }
    props.onChange(merged)
  }

  const handleInput = (input: HTMLInputElement) => {
    const scan = props.scan(input.value)
    if (scan.tags.length > 0) addValues(scan.tags)
    setDraft(scan.remainder)
    // The committed tags leave the field now, with the draft that replaces them.
    if (input.value !== scan.remainder) input.value = scan.remainder
  }

  const moveActive = (delta: number) => {
    const count = suggestions().length
    if (count === 0) return
    const next = activeIndex() + delta
    setActiveIndex(next < 0 ? count - 1 : next >= count ? 0 : next)
  }

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      moveActive(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      moveActive(-1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const highlighted = suggestions()[activeIndex()]
      if (highlighted !== undefined) {
        addValues([highlighted])
      } else {
        const parsed = props.parse(draft())
        if (parsed.length === 0 && props.keepUnresolvedDraft && draft().trim().length > 0) {
          return
        }
        addValues(parsed)
      }
      setDraft('')
    } else if (e.key === 'Escape') {
      setActiveIndex(-1)
    } else if (e.key === 'Backspace' && draft().length === 0 && props.selected.length > 0) {
      props.onChange(props.selected.slice(0, -1))
    }
  }

  return (
    <div class="filter-tags">
      <For each={props.selected}>
        {(value) => (
          <span class="filter-tag">
            {props.format(value)}
            <button
              type="button"
              class="filter-tag-remove"
              aria-label={t('site.filter.removeTag', { value: props.format(value) })}
              onClick={() => props.onChange(props.selected.filter((v) => v !== value))}
            >
              ×
            </button>
          </span>
        )}
      </For>
      <input
        id={props.inputId}
        class="filter-tags-input"
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={focused() && suggestions().length > 0 ? 'true' : 'false'}
        placeholder={props.selected.length === 0 ? props.placeholder : ''}
        value={draft()}
        onInput={(e) => handleInput(e.currentTarget)}
        onKeyDown={handleKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
      <Show when={focused() && suggestions().length > 0}>
        <div class="filter-tags-suggestions" role="listbox" aria-label={props.suggestionsLabel}>
          <For each={suggestions()}>
            {(option, index) => (
              <button
                type="button"
                role="option"
                ref={(el) => itemRefs.set(option, el)}
                aria-selected={activeIndex() === index() ? 'true' : 'false'}
                class={{ active: activeIndex() === index() }}
                onMouseEnter={() => setActiveIndex(index())}
                // preventDefault keeps the text input focused so the list stays open
                // for picking several values in a row.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  addValues([option])
                  setDraft('')
                }}
              >
                {props.format(option)}
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}
