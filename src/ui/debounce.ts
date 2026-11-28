import { onCleanup } from 'solid-js'

/** A debounced function: call it as `fn`, drop a pending call with `cancel`. */
export type Debounced<A extends unknown[]> = {
  (...args: A): void
  /** Drop a pending call. */
  cancel: () => void
}

/**
 * Debounce at the event: `fn` runs `delayMs()` after the last call. The delay
 * is read at call time. A delay of 0 or less runs `fn` synchronously (no
 * timer), which is what the e2e seam sets. No signals: it is plain code.
 */
export function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  delayMs: () => number,
): Debounced<A> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  const debounced = (...args: A): void => {
    cancel()
    const delay = delayMs()
    if (delay <= 0) {
      fn(...args)
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      fn(...args)
    }, delay)
  }
  return Object.assign(debounced, { cancel })
}

/**
 * {@link debounce} owned by the calling component: the pending call is dropped
 * when the owner is disposed. `fn` is kept as given, so pass a function that
 * reads props when it runs (`(term) => props.onSearch(term)`), never a prop's
 * value. Call it in a component body; a handler or timer
 * has no owner to clean up with, so it uses the plain {@link debounce}.
 */
export function useDebounced<A extends unknown[]>(
  fn: (...args: A) => void,
  delayMs: () => number,
): Debounced<A> {
  const debounced = debounce(fn, delayMs)
  onCleanup(debounced.cancel)
  return debounced
}
