/**
 * Dialog requests opened from plain code: one host per app.
 *
 * The card context menus and selection menus that open a dialog are unmounted
 * the moment they act, and the helpers behind them (bulk moves, trade adds, the
 * tag and category editors) are plain modules, so a request has to outlive the
 * code that made it. It lives here: each app creates one host in its root
 * providers and renders one dialog per key it offers, mounted while that key has
 * a request (`PromptOutlet`). Plain modules take the host as an argument;
 * components read it with `useContext(PromptHostContext)`, and a dialog mounted
 * away from the root reads its own request with {@link usePrompt}. An editor
 * opens its root dialogs through `editor.prompts` instead: a scope
 * ({@link createPromptScope}) dismissed with the editor, so a dialog does not
 * outlive the page that opened it.
 *
 * Each key names one dialog and types its request. Requests are held as plain
 * values (they carry callbacks and Scryfall card objects, which must not be
 * proxied), so the state is a single signal over a map from key to request.
 * Every open or close re-runs every `pending` reader; a reader that derives
 * something from its request reads it through a memo ({@link usePrompt}), whose
 * `===` gate stops other dialogs' requests from re-running it.
 *
 * "Only one at a time" is {@link PromptHost.tryOpen}'s return value, never a
 * `pending` read: a read lags a write made earlier in the same frame.
 *
 * Opening a request never belongs inside an action or an editor transaction: the
 * write would be held with the action, which then waits on the dialog forever.
 * Gather the answer in a plain `async` handler and pass it to the action.
 */

import {
  createContext,
  createMemo,
  createSignal,
  onSettled,
  useContext,
  type Accessor,
} from 'solid-js'
import { t } from '../i18n/t'
import { describeUnhandled } from '../util/assert-never'

declare const promptPayload: unique symbol

/**
 * Names one dialog and types its request. A module-scope constant made by
 * {@link promptKey}. The brand is a function of the payload, so `PromptKey<T>`
 * is invariant in `T` and an object literal is never a key.
 */
export type PromptKey<T> = { readonly id: string; readonly [promptPayload]: (payload: T) => T }

/** Any key, whatever its request type: what a host is offered and asked about. */
export type AnyPromptKey = { readonly id: string }

/**
 * A key for the dialog `id`, whose requests have type `T`. Each call is a new
 * key: requests are held by key object, and `id` only names it in an error.
 */
export function promptKey<T>(id: string): PromptKey<T> {
  // The one branding cast: the brand exists only in the type.
  return { id } as PromptKey<T>
}

/** The dialog requests of one app. */
export type PromptHost = {
  /** Whether this app mounts a dialog for `key`. Constant for the app's life. */
  offers: (key: AnyPromptKey) => boolean
  /** The request awaiting the user, or null. Reactive. */
  pending: <T>(key: PromptKey<T>) => T | null
  /**
   * Open the dialog, replacing a request already open for the same key.
   *
   * `onDismiss` is for an opener that waits on the answer (a printing prompt's
   * promise): it runs when a scope ({@link createPromptScope}) drops the
   * request unanswered, at its dismissal or when the scope replaces it with
   * its own next request. A dismissed scope opens nothing and runs it at once.
   * The app's own host never runs it: a helper may be handed either.
   */
  open: <T>(key: PromptKey<T>, prompt: NoInfer<T>, onDismiss?: () => void) => void
  /**
   * Open the dialog only when no request is pending for `key`, counting one
   * opened earlier in the same frame (which `pending` does not show until the
   * flush). Returns whether this request was opened.
   *
   * `onDismiss` as for {@link PromptHost.open}. A refusal answers false
   * alone, except a dismissed scope's, which runs `onDismiss` and answers false.
   */
  tryOpen: <T>(key: PromptKey<T>, prompt: NoInfer<T>, onDismiss?: () => void) => boolean
  /** Dismiss the dialog's request, if it has one. */
  close: (key: AnyPromptKey) => void
  /** Dismiss `prompt` when it is still the request pending for `key`. Answers whether it was. */
  closeRequest: (key: AnyPromptKey, prompt: unknown) => boolean
}

/**
 * The host for an app that renders a dialog for each of `offered`. Opening any
 * other key throws: a request nothing renders would leave its caller waiting
 * forever, so it is a programming error, never a state shown to the user.
 */
export function createPromptHost(offered: readonly AnyPromptKey[]): PromptHost {
  const offeredKeys: ReadonlySet<AnyPromptKey> = new Set(offered)
  const [requests, setRequests] = createSignal<ReadonlyMap<AnyPromptKey, unknown>>(new Map())
  const assertOffered = (key: AnyPromptKey): void => {
    if (!offeredKeys.has(key)) {
      throw new Error(t('errors.invariant.unhandled', { value: describeUnhandled(key.id) }))
    }
  }
  return {
    offers: (key) => offeredKeys.has(key),
    // The map holds each key's own request type: `open` and `tryOpen` are the
    // only writers, and both take the key's payload type.
    pending: <T>(key: PromptKey<T>) => (requests().get(key) as T | undefined) ?? null,
    open: (key, prompt) => {
      assertOffered(key)
      setRequests((prev) => new Map(prev).set(key, prompt))
    },
    tryOpen: (key, prompt) => {
      assertOffered(key)
      // The updater sees writes staged earlier in this frame; what the setter
      // returns says whether this very request is the one now held.
      const next = setRequests((prev) => (prev.has(key) ? prev : new Map(prev).set(key, prompt)))
      return next.get(key) === prompt
    },
    close: (key) => {
      setRequests((prev) => {
        if (!prev.has(key)) return prev
        const next = new Map(prev)
        next.delete(key)
        return next
      })
    },
    closeRequest: (key, prompt) => {
      // Decided inside the updater, which sees a request opened or replaced
      // earlier in this frame.
      let held = false
      setRequests((prev) => {
        held = prev.get(key) === prompt
        if (!held) return prev
        const next = new Map(prev)
        next.delete(key)
        return next
      })
      return held
    },
  }
}

/** One opener's requests: a host to open them through, and their dismissal. */
export type PromptScope = {
  /** The app's host, remembering what was opened through it. */
  prompts: PromptHost
  /**
   * Drop every request opened through {@link PromptScope.prompts} that is
   * still pending, running each one's `onDismiss`, and refuse every later one
   * the same way. For the opener's disposal. Writes the host.
   */
  dismiss: () => void
  /**
   * Refuse every later request, as {@link PromptScope.dismiss} does, leaving
   * the pending ones alone. Writes nothing, so an `onCleanup` may call it.
   */
  retire: () => void
}

/** A request a scope opened, with what dropping it owes its caller. */
type ScopedRequest = { readonly prompt: unknown; readonly onDismiss: (() => void) | undefined }

/**
 * The requests of one opener over `host`: a dialog rendered at the app root
 * outlives the page that asked for it, so the opener (an editor) opens its
 * requests through a scope and dismisses the scope when it is disposed. A
 * request the user answered, or one another opener replaced, is no longer the
 * scope's and is left alone.
 */
export function createPromptScope(host: PromptHost): PromptScope {
  const opened = new Map<AnyPromptKey, ScopedRequest>()
  let dismissed = false
  return {
    prompts: {
      offers: host.offers,
      pending: host.pending,
      open: (key, prompt, onDismiss) => {
        if (dismissed) {
          onDismiss?.()
          return
        }
        // The scope's own earlier request for the key, still pending, is
        // replaced unanswered: dropped, as a dismissal drops it.
        const replaced = opened.get(key)
        const dropped = replaced !== undefined && host.closeRequest(key, replaced.prompt)
        host.open(key, prompt)
        opened.set(key, { prompt, onDismiss })
        if (dropped) replaced.onDismiss?.()
      },
      tryOpen: (key, prompt, onDismiss) => {
        if (dismissed) {
          onDismiss?.()
          return false
        }
        const took = host.tryOpen(key, prompt)
        if (took) opened.set(key, { prompt, onDismiss })
        return took
      },
      close: host.close,
      closeRequest: host.closeRequest,
    },
    retire: () => {
      dismissed = true
    },
    dismiss: () => {
      dismissed = true
      for (const [key, request] of opened) {
        if (host.closeRequest(key, request.prompt)) request.onDismiss?.()
      }
      opened.clear()
    },
  }
}

/** The app's prompt host, provided once at the root. */
export const PromptHostContext = createContext<PromptHost>()

/** One dialog's view of its own request. */
export type PromptSlot<T> = {
  /** The request awaiting the user, or null. */
  pending: Accessor<T | null>
  /** Dismiss the request. */
  close: () => void
}

/**
 * A dialog's own request, for a dialog mounted away from the app root (the
 * editor shell's tags and categories dialogs, the always-mounted Find Other
 * Printings modal). Unmounting the dialog dismisses its request, so a request
 * left open never reaches the next dialog mounted for the same key.
 */
export function usePrompt<T>(key: PromptKey<T>): PromptSlot<T> {
  const prompts = useContext(PromptHostContext)
  // Gated: the host's map changes with every other dialog's request too, and
  // the memo's `===` stops those changes from re-running this dialog.
  const pending = createMemo(() => prompts.pending(key))
  const close = (): void => prompts.close(key)
  // Closing writes the host, which an `onCleanup` may not do.
  onSettled(() => close)
  return { pending, close }
}
