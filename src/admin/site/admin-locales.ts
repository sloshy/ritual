/**
 * The UI languages this admin build can speak.
 *
 * Deliberately **not** the card-language setting (`EditorSettings.defaultLanguage`). That
 * one picks which printing of a card is recorded; this one lists the languages
 * of the interface. A Japanese interface listing English printings is a valid,
 * expected combination.
 */

import { renderableLocales } from '../../generated/locales'
import { isLocaleTagError, parseLocaleTag } from '../../i18n/locale-tag'
import type { LocaleTag } from '../../i18n/types'

/**
 * Test seam for the locales this deployment offers, mirroring `__ritualLocale__`.
 *
 * The public site learns its locale list from `index.json`, which a spec can
 * mock; the admin's list is baked into the bundle (see {@link availableLocales}),
 * so a spec exercising the *switcher* needs a way in. Never set outside tests.
 */
export type AdminLocalesOverride = { __ritualAdminLocales__?: readonly string[] }

/**
 * Parse a tag list handed in by a test seam. Unparseable entries are dropped
 * rather than failing the boot — the seam is only ever set by a spec, and a
 * typo there should show up as a missing switcher option, not a blank admin.
 */
function parseLocaleList(tags: readonly string[]): LocaleTag[] {
  const parsed: LocaleTag[] = []
  for (const raw of tags) {
    const tag = parseLocaleTag(raw)
    if (!isLocaleTagError(tag)) parsed.push(tag)
  }
  return parsed
}

/**
 * Every locale this admin build can render.
 *
 * `ritual admin` writes exactly these dictionaries into `.admin-dist/locales/`
 * on every start (see `writeAdminBootAssets`), so the list and the files it
 * names come from the same generated module and cannot drift. English is first
 * and is always present — it is inline in the bundle and never fetched.
 */
export function availableLocales(): readonly LocaleTag[] {
  const override = (globalThis as typeof globalThis & AdminLocalesOverride).__ritualAdminLocales__
  return override === undefined ? renderableLocales : parseLocaleList(override)
}
