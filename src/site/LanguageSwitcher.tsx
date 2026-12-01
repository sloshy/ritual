// The UI-language switcher, sitting beside the theme control in the site
// header (and, when the header folds, in its collapsible utility row — it
// renders wherever `HeaderControls`' controls do, so both layouts get it from
// one definition).
//
// Deliberately *not* the card-language setting: this picks the language Ritual
// speaks, while `defaultLanguage` picks which printing of a card is shown. The
// two are orthogonal — a Japanese UI listing English printings is a valid,
// expected combination — and the wording keeps them apart.
//
// Each locale is named in its own language ("Deutsch", not "German"), which is
// the only naming a reader who cannot read the current language can act on.

import { type Component, For, Show } from 'solid-js'
import { isLocaleTagError, parseLocaleTag } from '../i18n/locale-tag'
import type { LocaleTag } from '../i18n/types'
import { useT } from '../ui/i18n'

export type LanguageSwitcherProps = {
  /** What the picker shows: the pick while its dictionary loads, else the locale in force. */
  locale: LocaleTag
  /** Every locale this deployment ships a dictionary for, English first. */
  available: readonly LocaleTag[]
  /** Pick a locale. Loading and applying it is the caller's job. */
  onChange: (tag: LocaleTag) => void
}

/**
 * A locale's name in its own language, falling back to the tag itself.
 *
 * `Intl.DisplayNames` is asked for the name *in that locale* — the whole point
 * of an endonym — and answers with the tag for a language it has no name for,
 * which is already the fallback we want. The try/catch covers a tag ICU rejects
 * outright; `parseLocaleTag` should have caught that long before here.
 */
export function localeEndonym(tag: LocaleTag): string {
  try {
    const names = new Intl.DisplayNames([tag], { type: 'language', fallback: 'code' })
    return names.of(tag) ?? tag
  } catch {
    return tag
  }
}

/**
 * Renders nothing when the site ships a single locale: a picker with one option
 * is noise, and the English-only build is the common case.
 */
export const LanguageSwitcher: Component<LanguageSwitcherProps> = (props) => {
  const t = useT()

  return (
    <Show when={props.available.length > 1}>
      <div class="language-switcher currency-selector">
        <label class="currency-label" for="ui-locale">
          {t('site.header.languageLabel')}
        </label>
        <select
          id="ui-locale"
          class="currency-select"
          aria-label={t('site.header.language')}
          value={props.locale}
          onChange={(e) => {
            // The option values come from `available`, which is already parsed —
            // but the element's value is a `string` as far as the DOM is
            // concerned, and `LocaleTag` is only mintable by the parser.
            const tag = parseLocaleTag(e.currentTarget.value)
            if (!isLocaleTagError(tag)) props.onChange(tag)
          }}
        >
          {/* The rows are the tags themselves, which key by value: an option
              kept across a change of the offered locales keeps the select's
              value, which is not re-applied when a matching option is replaced. */}
          <For each={props.available}>
            {(tag) => (
              <option value={tag} lang={tag}>
                {localeEndonym(tag)}
              </option>
            )}
          </For>
        </select>
      </div>
    </Show>
  )
}
