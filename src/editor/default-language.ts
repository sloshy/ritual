/**
 * The default card language: the language stamped on newly added cards. A bare
 * card line always means `en` regardless of this value — files stay
 * self-describing — so this only ever influences what *new* entries are
 * written as, never how existing lines are read.
 *
 * {@link resolveDefaultLanguage} resolves the effective value in precedence
 * order:
 *
 * 1. The `__ritualDefaultLanguage__` global — the end-to-end test seam, so a
 *    test can pin the language without a config file. Read at call time and
 *    always wins, so a configured value can never leak into an assertion.
 * 2. The configured `defaultLanguage` the caller passes (the editor settings
 *    pass the one in their app's config in force).
 * 3. {@link DEFAULT_CARD_LANGUAGE} (`en`).
 *
 * This module is browser-safe (no node imports).
 */

import { DEFAULT_CARD_LANGUAGE, isCardLanguage, type CardLanguage } from '../card/card-language'

/**
 * Test-seam override for the default language, set on the global object.
 * Shared with the e2e helper that injects it.
 */
export type DefaultLanguageOverride = { __ritualDefaultLanguage__?: string }

/** Resolve the effective default language from the configured one (see module doc for precedence). */
export function resolveDefaultLanguage(configured: CardLanguage | undefined): CardLanguage {
  const override = (globalThis as unknown as DefaultLanguageOverride).__ritualDefaultLanguage__
  if (typeof override === 'string' && isCardLanguage(override)) return override
  return configured ?? DEFAULT_CARD_LANGUAGE
}
