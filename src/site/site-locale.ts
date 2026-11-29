import { createSignal, type Accessor } from 'solid-js'
import { createLocaleApplier } from '../i18n/dictionary-fetch'
import { localeDirection } from '../i18n/direction'
import { appliedLocaleTag, setLocale as setRuntimeLocale, writeStoredLocale } from '../i18n/runtime'
import type { LocaleTag } from '../i18n/types'
import { useI18n } from '../ui/i18n'

/** The site's UI language, as the header's language switcher reads and changes it. */
export type SiteLocale = {
  /**
   * The UI locale in force: the one a dictionary is actually loaded for, which
   * is not always the one asked for (an unreachable dictionary degrades to
   * English rather than failing).
   */
  uiLocale: Accessor<LocaleTag>
  /**
   * Switch the UI language: fetch the dictionary if it is not loaded yet, apply
   * it, remember the choice, and restamp `<html lang dir>`. Resolves with the
   * locale actually applied, or `undefined` when a later switch overtook this
   * one (which then applies and remembers nothing).
   */
  switchLocale: (tag: LocaleTag) => Promise<LocaleTag | undefined>
}

/**
 * Stamp the locale onto the document, matching what the shell's `boot.js` did
 * before first paint, so a runtime switch leaves no stale `lang` behind for
 * screen readers, hyphenation, or a right-to-left stylesheet.
 */
export function applyDocumentLocale(tag: LocaleTag): void {
  const element = document.documentElement
  element.lang = tag
  element.dir = localeDirection(tag)
}

/**
 * The site's locale switching: a switch applies the locale to the runtime, the
 * document and the i18n store, which every `t()` reads. The boot locale is
 * applied before the app is built (`createSiteData`), so the seed below is it.
 */
export function useSiteLocale(): SiteLocale {
  // Seeded from the runtime as plain state: the applier below keeps it in step.
  const [uiLocale, setUiLocale] = createSignal<LocaleTag>(appliedLocaleTag())
  const { setLocale: publishLocale } = useI18n()

  // Latest wins: a call a later one overtook applies nothing.
  const applyLocale = createLocaleApplier((usable) => {
    setRuntimeLocale(usable)
    applyDocumentLocale(usable)
    setUiLocale(usable)
    publishLocale(usable)
  })

  const switchLocale = async (tag: LocaleTag): Promise<LocaleTag | undefined> => {
    const applied = await applyLocale(tag)
    // What was applied, not what was asked for: if the dictionary could not be
    // fetched this remembers English, so the next load does not re-run a fetch
    // that just failed. A switch a later one overtook remembers nothing.
    if (applied !== undefined) writeStoredLocale(applied)
    return applied
  }

  return { uiLocale, switchLocale }
}
