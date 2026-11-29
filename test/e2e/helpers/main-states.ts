import type { Page } from '@playwright/test'

/** What the page's `<main>` showed at one moment. */
export type MainState = {
  /** Whether any "Loading" text was on screen. */
  loading: boolean
  /** The `data-name` of every card tile, in document order. */
  cards: string[]
}

/** The states {@link recordMainStates} has seen. */
export type MainStateLog = {
  /** Every distinct state observed so far, in order, the one at the start included. */
  states: () => Promise<MainState[]>
}

/** The page-side recorder's global, so the log can be read back. */
const LOG_KEY = '__ritualMainStates__'

/**
 * Note every distinct state `<main>` passes through from now on, from inside
 * the page: a `MutationObserver` reads it after each batch of DOM changes, so a
 * state that lasted a single frame is caught where polling from the test would
 * miss it.
 */
export async function recordMainStates(page: Page): Promise<MainStateLog> {
  await page.evaluate((key) => {
    const main = document.querySelector('main')
    if (main === null) throw new Error('recordMainStates: the page has no <main>')
    const log: { loading: boolean; cards: string[] }[] = []
    const read = () => ({
      loading: (main.textContent ?? '').includes('Loading'),
      cards: [...main.querySelectorAll<HTMLElement>('.card-item')].map(
        (item) => item.dataset.name ?? '',
      ),
    })
    const note = () => {
      const state = read()
      const last = log.at(-1)
      if (last === undefined || JSON.stringify(last) !== JSON.stringify(state)) log.push(state)
    }
    note()
    new MutationObserver(note).observe(main, {
      childList: true,
      subtree: true,
      characterData: true,
    })
    Object.assign(window, { [key]: log })
  }, LOG_KEY)
  return {
    states: () =>
      page.evaluate(
        (key) => (window as unknown as Record<string, MainState[]>)[key] ?? [],
        LOG_KEY,
      ),
  }
}
