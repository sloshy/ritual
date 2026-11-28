import type { ApiActionMessage } from '../../api/result'
import { renderSyncMessage } from '../../sync/message'
import { useI18n } from '../../ui/i18n'

/**
 * `const text = useApiText()` at the top of a component, then `text(held)` in
 * JSX: a held message rendered in the reader's language, tracking the locale
 * signal so a switch relabels it on screen.
 */
export function useApiText(): (message: ApiActionMessage | null) => string | null {
  const { locale } = useI18n()
  return (message) => {
    if (message === null) return null
    return typeof message === 'string' ? message : renderSyncMessage(message, locale())
  }
}
