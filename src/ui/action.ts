import { affects, refresh, until, type Refreshable } from 'solid-js'

/** A typed `yield` for actions: `const saved = yield* call(api.save(draft))`. */
export function* call<T>(promise: Promise<T>): Generator<Promise<T>, T, unknown> {
  // The action runner resumes the generator with what the yielded promise resolved to.
  return (yield promise) as T
}

/** Anything `refresh` accepts. */
export type Reloadable = Refreshable<unknown>

/**
 * Re-ask each source and wait for all of them. `yield reloaded(a, b)` as an
 * action's last step keeps its saving flag up until the fresh data is on
 * screen and lands the action's other writes in the same frame. Never rejects:
 * a failed reload reaches the `<Errored>` around whatever reads the source.
 */
export function reloaded(...sources: Reloadable[]): Promise<void> {
  return Promise.allSettled(sources.map((source) => refresh(source))).then(() => undefined)
}

/**
 * A Try again for `source`: marks it pending (`affects`, so a bare re-ask is
 * not quiet), re-asks it, and ignores further calls until that answer lands
 * (a read of `isPending` lags the click that started the retry, so a fast
 * double click would otherwise ask twice). Each call returns the promise for
 * the answer, which never rejects, or `undefined` when it was ignored.
 */
export function createRetry(source: Reloadable): () => Promise<void> | undefined {
  let out: Promise<void> | null = null
  return () => {
    if (out !== null) return undefined
    affects(source)
    const asked = reloaded(source).then(() => {
      out = null
    })
    out = asked
    return asked
  }
}

/** The value `settled` waits for, boxed so a falsy value still counts as settled. */
type SettledValue<T> = { value: T }

/**
 * A promise for the value a reactive expression settles to, for imperative
 * code (an event handler, `onSettled`, an effect's apply). Use it to wait for
 * what a write just started loading: make the write first, then call it. It
 * waits out the load the write started, for a deferred source too (whose
 * ordinary readers keep the previous value meanwhile), and rejects with the
 * source's error, so `catch` it.
 *
 * `signal` ends the wait: the promise rejects with the signal's reason when it
 * aborts. Pass one the caller aborts in a body-level `onCleanup` when the wait
 * must not outlive its component.
 *
 * The read starts one microtask later: by then the frame's writes have been
 * flushed, so it sees the load they started and not the value from before
 * them. Do not `yield` it in an action for an input the action wrote: that
 * write is held until the action settles, which would wait on this promise.
 */
export function settled<T>(read: () => T, signal?: AbortSignal): Promise<T> {
  return Promise.resolve()
    .then(() => until((): SettledValue<T> => ({ value: read() }), { signal }))
    .then((box) => box.value)
}
