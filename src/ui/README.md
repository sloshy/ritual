# Web UI conventions (Solid 2)

Both browser apps are Solid 2 (`solid-js` 2.x, `@solidjs/web`, compiled by `@solidjs/compiler`): the public site (`src/site`, with the shared `src/list-view`, `src/editor` and `src/ui` layers) and the admin app (`src/admin/site`). This file is how Ritual writes Solid. It applies to every module in those five directories.

Solid 2 is not Solid 1 and it is not React. Pattern-matching from either is the main source of bugs here.

## References, in the order to trust them

1. The files that ship with the installed version, so they always match it:
   - `node_modules/solid-js/skills/solid-2.0/SKILL.md`: the primer. Read it before writing or reviewing Solid code.
   - `node_modules/solid-js/CHEATSHEET.md`: every API on one page.
   - `node_modules/solid-js/skills/reactivity-diagnostics/SKILL.md`: one section per dev diagnostic code, with the repair.
   - `node_modules/solid-js/diagnostics.json`: the list of codes.
2. <https://docs.solidjs.com> (each page has a `.md` twin; `/llms-full.txt` is the whole site). The pages this file leans on: `concepts/async-reactivity`, `concepts/mutations`, `concepts/stores`, `guides/avoid-unnecessary-effects`, `guides/state-management`, `guides/data-fetching-patterns`.
3. This file, for the choices that are Ritual's own.

## What checks it

- **Lint**: the rules of `eslint-plugin-solid`'s `v2` config run over the web sources as part of `bun run lint`. There is no suppressions file and no inline disable.
- **Dev diagnostics fail the e2e suite.** The Playwright servers build the apps with Solid's development build, which prints `[CODE] message` to the console. Every spec imports `test` from `test/e2e/helpers/test.ts`, whose fixture fails a test that printed a structural diagnostic or threw an uncaught page error. Nothing is allowlisted. There is no project allowlist; only a test that provokes a code on purpose names it in its own `allowDiagnostics`. `RITUAL_E2E_DIAGNOSTICS=report bun run test:e2e` then `bun run scripts/e2e-diagnostics.ts --top 20` shows what the suite prints. Fix the cause. Never silence a code with `untrack`, `ownedWrite` or a deferred write.
- **Reactive behaviour is tested in Playwright.** `bun test` resolves `solid-js` to its server build: effects never run and memos do not recompute. Unit tests cover the plain modules the UI is built on (the editor model, parsers, filters, sorters, fetchers, the pure halves of every store), never signals or components.

## Where state lives

Ask in this order and stop at the first yes.

| Question                                          | Home                                                                                                                                      |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Should a shared link or a reload reproduce it?    | The URL hash (`src/site/list-view-url.ts`, the address of the view on screen in `src/site/routing.ts`, `src/admin/site/routing.ts`).      |
| Does the server or a built file own it?           | An async memo or a store created from a function. The client holds a view, not a copy. Change it through an action, then reload the view. |
| Does one component read and write it?             | A signal or store in that component.                                                                                                      |
| Do nearby components need it?                     | Their common parent, passed down as props.                                                                                                |
| Do distant components, or the whole app, need it? | A store created in a provider and read with `useContext`. App-wide providers sit at the app root.                                         |

Module scope holds constants and `createContext` calls, nothing reactive. No `createSignal`, `createStore`, `createMemo` or `createEffect` runs while a module loads. A plain (non-reactive) module variable is fine for something set once before the first render and never changed. A table of `dynamic(…, { static: true })` tags is a constant: a static source is called once, untracked, and creates nothing reactive (`PRIMER_HEADING_TAGS` in `src/site/PrimerRenderer.tsx`).

A page never reads a link's state from `window.location` and never rewrites the address with `history.replaceState`; it navigates by an `href` or by setting the hash. The public router owns the address: it reads a link once per navigation, applies what a link it takes asks of app-wide state in the frame that writes the route (a link to the view on screen that names its own view is left unapplied, in the address bar, for a reload), and hands the view on screen its query (`ViewAddress.query`, plain, read once while a page is built; whether a page uses it is `LinkedViewContext`, a plain boolean fixed for the subtree) and a guarded `replace` (and `repath`, which moves the path without taking the query as the view's own), which do nothing while a navigation is on its way or once the address bar names another view.

A state module exports a store type, a `createX(inputs)` factory and a default-less `XContext`. The factory never calls `useContext`: what it needs from another store is an argument, wired in the app's `providers.tsx` (`src/site/providers.tsx`, `src/admin/site/providers.tsx`), which calls each factory once. A missing provider throws; do not wrap `useContext` in a hook that re-checks. A context gets a default only when the default is a real, inert fallback. Pass stores, accessors and functions in `value`, never a value read at provider setup.

Config that a built file or the server owns (enabled price stores, the default card language, whether sell mode is offered, the API base) is passed to stores as accessors and derived. Nothing copies it into a signal, except the plain state that loaders' continuations write (next paragraph): the public site's boot locales, the admin's sell offer, and the admin's config as last read (`AdminConfig.lastRead`, the one copy of the admin's config, written by the load's continuation), because the admin's config and status are re-asked with `refresh` while pages are being built. The admin's locale, price stores and editor settings derive from that copy.

**Each app boots behind a gate.** The public site's index is loaded by `createSiteData` and the app below `SiteBoot` is constructed after its first value; the admin's shell is constructed after the server's status, the session probe and `/api/config` have answered. So config-derived values are never pending inside either app, and handlers may read them. Stores that need config are created inside the gate (`SiteConfigProviders`: the site session, the public pricing store and the editor settings; `AdminConfigProviders`: the editor settings) or above it over plain state (the admin's pricing store, in `AdminProviders`); the rest are created at the root. A store created above a gate derives nothing from what the gate waits for: a source whose first load fails would throw into its computation, above the boundary, and halt the app. It is handed plain state that the loader's continuation writes, or memos over it (`SiteData.bootLocales`, `AdminConfig.configuredLocale` and `AdminConfig.priceConfig` over `AdminConfig.lastRead`, `AdminSession.sellOffered`), which answers a default until the load has answered (`undefined` for the i18n store; the shipped price stores and no sell offer for the admin's pricing store, which sits above the sign-in gate so sell mode and a picked store outlive a sign-out). A store inside a gate derives from config only when that config is a value in force or plain state, never a source re-asked with `refresh`: inside `SiteConfigProviders` the public pricing store and the editor settings derive from the site index; inside `AdminConfigProviders` the editor settings derive from `AdminConfig.lastRead`.

A mounted component that must be visible to a store above it (the editor's header controls, the page's selection) registers in `onSettled` and unregisters in the returned cleanup. An accessor registered this way must not read anything derived from the store it registers with: a dependency loop never settles and prints no diagnostic. Nor may it read what a boundary below the store waits for (a list's detail, an editor's session): when that data's re-read fails, the read throws into the store's computation, above every boundary, and halts the app (`REACTIVITY_HALTED`). Data a page loads reaches a store above it as a write where it arrives (a loader's continuation: a list's baked quotes go into the quote book), and a computation that follows a page's data is created under that page (its quote demand). The other kind of registration is with a plain registry that only handlers ask (`src/admin/site/list-writes.ts`, the list views a header bulk action writes behind): plain closure state, read and called only from handlers and promise continuations, registered in the component's or hook's body with its `onCleanup`, so it exists before the page settles.

A dialog opened from plain code is a prompt-host request (`src/ui/prompt-host.ts`): its key is a module-scope `promptKey<T>()`, listed in the app's `createPromptHost([...])`, and its dialog is rendered by `<PromptOutlet>` at the app root or reads its request with `usePrompt` when it is mounted elsewhere. Components read the host with `useContext(PromptHostContext)`, except an editor's: an editor opens its root dialogs through `editor.prompts`, a scope (`createPromptScope`) that dismisses them with the editor, so a dialog never outlives the page that opened it. A root dialog's close dismisses its own request only. "Only one at a time" is `tryOpen`'s return value, never a `pending` read, and a request is never opened inside an action.

Plain helper modules (resolvers, formatters, fetchers) do not reach for app state. They take what they need as arguments: a `DataConnection` for the backend, `PriceReads` for prices and quotes, the session cache, the `PromptHost`.

## Derive before you sync

Before writing `createEffect`, go down this list and stop at the first that fits:

1. A plain function, when the value is cheap and read in one place.
2. `createMemo`, when it is shared, costly, or needs an equality gate.
3. An async memo, a store created from a function, or a projection, when the value comes from a request.
4. A writable derivation, `createSignal(() => source())`, when local state starts from, or resets with, something else: a draft seeded from a prop, a dialog field that clears when its subject changes. Put a memo in front when only a change of the seed's **value** should reset the local edit. Remounting with `<Show keyed>` is the other way to reset a subtree: a page that shows one list at a time is keyed on that list, so its sort, grouping and filters start again from the link or the defaults for each list and are never re-seeded while it is mounted.
5. The event handler or action that causes the change, when "X happened, so also do Y".
6. `onSettled`, for setup that starts after the first render. Return the teardown.
7. `createEffect`, only at an imperative boundary: `localStorage`, `document`, the address bar (through `ViewAddress.replace` or `ViewAddress.repath`), observers, timers, focus, scroll, a third-party widget.

An effect whose apply phase writes a signal or store is a relay (`EFFECT_RELAY_TEAR`): everything reading the copy paints one flush behind everything reading the source. The only state an effect writes is what a callback from the outside world reports (a listener, a timer, an observer measuring layout).

Effects use the two-function form: the compute tracks and is pure; the apply is untracked, reads nothing reactive that the compute did not hand it, does the side effect and returns its cleanup. An effect never compares, so put a memo in front when the apply should run only on a real change.

State that became unavailable (a buylist filter outside sell mode, a price sort with no price store) is ignored where it is read, by a pure function over the state and what is available now. It is not cleared by an effect.

A value taken once for the life of a mounted component is a latched memo, `createMemo((prev) => prev ?? props.detail)`, in a component its parent remounts per subject. Its readers are computations, derivations and handlers; read in the component body it is a setup read like any other.

For selection over many rows, use a keyed projection (`createProjection`, `draft[id] = true`), so only the rows that changed re-render, not every row comparing itself to the selected id.

A memo that returns an array or object gets an equality gate (`sameItems` from `src/ui/equals.ts`, or a field-wise comparison) when equal content must not re-run its readers (`UNSTABLE_MEMO_OUTPUT`).

## Props, hooks and JSX

- Read props as `props.x`, where the value is used: JSX, a memo, an effect's compute, a handler, an `onSettled` callback. Never destructure, and never read a prop or signal at the top of a component body or at the top of a `<For>`/`<Show>`/`<Match>` callback (`STRICT_READ_UNTRACKED`). A function that renders a row is a component, not a render function called from a callback.
- JSX props take values (`<Row count={count()} />`). Hooks take accessors (`useThing(() => props.id)`) and read them in their own memos and effects. A hook never takes a snapshot of something that can change.
- Never call a hook conditionally. Pass it an accessor that says whether it is active.
- `merge` and `omit` replace `mergeProps` and `splitProps`; `undefined` overrides in `merge`.
- Spread a component's own `props` or a constant object. A spread of an expression over props (`{...props.shell}`) makes every prop of the child a reactive read, and a read in the child's body then prints `STRICT_READ_UNTRACKED` for a value named `merge`.
- Classes are arrays and objects, one class per entry: `class={['card', props.class, { active: on() }]}`. No template literals, `+`, or `.join(' ')` over conditions.
- An event handler binds once. Decide inside a stable handler; `onClick={cond() ? a : b}` never re-evaluates. Wrap a prop handler: `onClick={() => props.onClose()}`.
- Attributes are lowercase. A boolean is presence or absence, so ARIA and `data-*` states take the strings `'true'` and `'false'`.
- `<For>` keys by identity by default; give it `keyed={(row) => row.id}` when rows are re-fetched or rebuilt objects (`UNSTABLE_LIST_IDENTITY`). `<For keyed={false}>` is for positional lists and `<Repeat>` for a count. A row under a key function is a component given the row's value (`<Tile card={card()} />`), built by a function that reads nothing itself and is passed by name, or a single intrinsic element written inline that reads the row only through its accessor (`{(option) => <option value={option().value}>{option().label}</option>}`): a render prop that is an expression rebuilds every row when it re-evaluates. Local state a row derives from its item gets a memo in front, since the item notifies on every rebuild.
- `dynamic(() => Component)` from `@solidjs/web`, not `<Dynamic>`.
- Inputs are not controlled. Typing lives in a draft signal written from `onInput`; commit on change or submit. When a handler rejects or rewrites input, also set `event.currentTarget.value`. A field whose stored value is a normalised form of the text (a trimmed string, a parsed list or number) binds that value and commits in `onChange`: committing per keystroke writes the normalised text back over what is being typed.
- A `<select>` is bound by `value` on the element, with plain `<option value>` children and no `selected` on any option: one binding owns the selection, and per-option `selected` bindings fight the browser's own single-selection rule (`UNCOMMITTED_INPUT_OVERWRITTEN`). An option that can outlive a change of the list keeps its element: iterate the values themselves, or key the rows by the option's value (`<For each={options} keyed={(option) => option.value}>`) when they are row objects rebuilt on each read. A value whose option is not there yet is applied when the option is inserted; a value that already matched is not re-applied when its option is replaced, so the bound value must be one of the options in every update.
- Setup that can start once the first render has settled, together with its teardown (subscribe and unsubscribe, start and stop a timer), goes in `onSettled(() => { …; return teardown })`. Teardown alone, for something created during setup, in a ref callback or later in a handler, is `onCleanup` in the body; so is the release of anything that must exist before the first render settles (a navigation guard, the router's listener). Never `onSettled(() => () => teardown)`: that teardown is registered only if the component reaches settle, and one discarded behind a `<Loading>` fallback never does. The exception is a teardown that writes reactive state (dismissing a prompt, flushing a pending commit): an `onCleanup` may not write (`REACTIVE_WRITE_IN_OWNED_SCOPE`), so it is returned from `onSettled`, and only to undo what a handler did after the first render settled.
- A dialog's `onOpen` is for focus. What a dialog shows when it opens is a writable derivation keyed on its open state or its request. A field that starts afresh on each open is `createSignal((prev) => (opened() ? seed() : prev))`, with a memo in front of each prop it reads (`const opened = createMemo(() => props.open)`, likewise the seed), so a prop that re-evaluates to the same value leaves the draft alone; a close keeps the draft through the exit animation. A dialog with several such fields reads its props once per opening with `createOpeningSeed(opening, read)` (`src/ui/opening-seed.ts`) and builds each field with its `perOpening(fromSeed, closed)`.

## Reading data

A request is a derivation, not an effect.

```tsx
const detail = createMemo(() => {
  const connection = backend.connection()
  return fetchListDetail(connection, { type: props.listType, slug: props.slug })
})

<LoadBoundary on={props.slug}>
  <ListBody detail={detail()} />
</LoadBoundary>
```

`LoadBoundary` (`src/ui/LoadBoundary.tsx`) is `<Loading>` around `<Errored>` with the shared fallbacks: `LoadingSpinner` or a `LoadingNote`, and `LoadFailed` with a Try again button.

- **Fetchers throw.** They return the data or throw a `SyncMessageError`: `LoadError` (`src/ui/load-error.ts`) from the public fetchers, `AdminApiError` (`src/admin/site/api-client.ts`) from the admin client. Its `message` is worded with `t()` for the console and it carries the message unrendered, which `LoadFailed` and the admin alerts render, so text on screen follows a language switch. No `{ ok: false }` results, no `null` for "failed".
- **No hand-rolled request state.** No `loading`/`failed` signals, no request counters, generation numbers or `refreshKey`s, no `AbortController` kept only to ignore a stale answer. A superseded run's result is dropped by Solid.
- **Read every reactive input before the first `await`**, the `DataConnection` included. A read after it is not tracked. Write the compute as a plain function that returns a value or a promise; an `async` function turns "nothing to fetch" into a pending state.
- **A fetcher reads nothing reactive after its first `await`** (`UNTRACKED_READ_AFTER_AWAIT`), and that includes the locale: it does not call `t()`. It throws an error that carries its message as a key (`new LoadError(key)`, `asLoadError(error, key)`), and the boundary words it. Whatever the request depends on is read before the first `await`, or passed in as an argument.
- **Cancel only when the request is worth cancelling**: `onCleanup(() => controller.abort())`, registered before the first `await`.
- **Never `try`/`catch` around a reactive read** (`CAUGHT_REACTIVE_READ`); a pending read throws on purpose. Catching an awaited plain promise is fine.
- **Fetch high, block low.** Create the memo where every reader can reach it; put the boundary as low as the layout allows, around the part that actually reads the value. Headings and page chrome stay outside; controls whose options come from the data go inside. A boundary that belongs to a dialog is rendered inside the dialog body. Do not read the same async value both inside and outside its boundary (`LOADING_ON_OUTSIDE_HOLD`). A pending read with no boundary between it and the app root falls back to the app's boot boundary.
- **Reload with `refresh(source)`** from a handler or an effect's apply. It is quiet; write `affects(source)` first when the reload should read as pending. Inside an action, reload with `yield reloaded(source)` (see below).
- **A Try again is `createRetry(source)`** (`src/ui/action.ts`): it marks the source pending, re-asks it, and ignores clicks until that answer lands (a read of `isPending` lags the click that started it, so a hand-written retry needs that flag). It returns the answer's promise, or `undefined` for an ignored click. That is for a memo. A deferred source (`createDeferred`) serves its last value while it is re-asked and never reads as pending, so its Try again is an action with an optimistic flag: `setRetrying(true)`, then `yield reloaded(source)`, behind a plain closure flag (Import CSV's target lists).
- **A source that is re-asked keeps its last value when the re-ask fails.** A rejected `refresh` replaces content that is on screen with the error fallback. So a source re-asked while its content is on screen (after a run, on navigation, on a timer, on tab focus) is `createMemo(keepingLast(() => api.status()))` (`keeping-last.ts`); only its first load throws. A source whose stale value the next save would be built from (Manage Lists' config and rows) stays a plain memo, with the outcome line outside its boundary. That shape is for a source whose readers are already on screen (a page's own status). A source read by components that keep being constructed while it is re-asked (the site index) is never re-asked with `refresh`: during the flight every newly constructed reader pends. Load it once behind the boot gate, hold the value in force as a writable derivation over that load (`createSignal(() => booted())`), and write it from a plain background fetch. Where an empty value is the real first picture (the admin's lists for its move menus), the signal starts empty and the same coalesced background fetch fills it; there is no load to gate on.
- **Lists that are re-fetched keep row identity**: `createProjection(async () => rows, [], { key: 'id' })` or `createStore(fn, seed)`, not a memo of fresh objects. A derived store's function **returns** the value, which is reconciled; `reconcile(value)(draft)` is for a plain store's setter and throws on a derive function's draft.
- **A session cache that accumulates** inside one component (the Find page's fetched lists) is a derivation over its previous value, `createMemo((prev) => …)`: it awaits what is missing and answers `prev` itself when nothing was added. Return a plain value when there is nothing to fetch so the read does not pend. Two plain external stores exist for the life of the app, each written where its data arrives (a handler, after a `yield`, a promise continuation) and never from a computation. The Scryfall session cache (`src/list-view/session-cache.ts`): `seed*` write no signal; `putFetched*` bump `version` from a handler, after a `yield`, or in a promise continuation; a memo that overlays reads it through `overlaid()`; `overlay` answers a card only when it was fetched this session, and a seeded card never replaces the caller's. The quote book (`src/list-view/pricing.ts`) is a signal in the pricing store: a list's loader folds its baked quotes in (`quotes.absorb`); a surface that prices printings no list carried owns a deferred request for what the book does not answer yet (`quotes.demand`), behind a gated memo so a write that leaves the request covering what is outstanding does not restart it, and the request's continuation folds the answer in; the feed's refresh empties the book and starts the next epoch (`quotes.invalidate`). The epoch is data in the book: a demand reads it as a key, and an answer that names an earlier one is dropped by the fold. A continuation reads no signal (`UNTRACKED_READ_AFTER_AWAIT`): it writes with the updater form, from values captured before the request. A page's share cache (`src/site/list-shares.ts`) is the same kind of plain store with a page's life: `useShareFilterContext` creates it over the app's share source, it holds the keys of each list the page selected (written by the load's continuation) and the loads still out (registered by the compute that starts them), and it has no signal of its own (the page's deferred index that awaits a load is the notification). A page built later asks again. The combined view's page lasts as long as its route, across selections, so its share keys are as old as its first pick of each list.
- **Failure as a value** only where a failure must degrade the content instead of replacing it (a quote request, a wizard step whose Next button depends on it): catch the awaited request, not the reactive reads, and put the outcome in the data.
- **`loadingValue`** is for a source whose placeholder is the real UI with no rows (an empty option list, a search index), or one that must never suspend, which then reads plain signals only (the i18n store). Type the placeholder honestly and put its provenance in the data (`loaded: false`); never `loadingValue: undefined`. It is not a way to avoid a boundary.

After the first value, a change to an input **holds** the screen until the new data is ready. That is the default, and every held update must be acknowledged (`SILENT_HOLD`). Choose per fetch what the user sees while it is in flight:

| The user should see                                          | Use                                                                                                 |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| The old content, dimmed, until the new is ready              | The default hold, plus `isPending(() => data())` on the content (`class={{ 'is-pending': … }}`).    |
| The control they touched move now                            | `latest(input)` on the control (the tab, the search box, the picker), a plain read for the content. |
| A placeholder for a new subject (another list, another card) | `<LoadBoundary on={key()}>` around that content.                                                    |
| The rest of the page move on while one panel catches up      | `createDeferred` for that panel's data, `isPending` to dim it.                                      |

`isPending` reports a change in flight, not a first load and not a "saving" state.

A hold captures every write made in the same frame. A source read inside a dialog, or behind a switch the user just flipped, must not hold that click: give the reader a boundary created with the dialog, `<LoadBoundary on>`, or make the source `createDeferred`. To land a write on its own beside a held one, use `onFlush`.

A handler does not read a source that may still be loading its first value: the read throws, and after a failed load it throws the error. A value a handler or a navigation guard needs is a plain signal, a deferred source with a synchronous first value, a source with a `loadingValue`, or config behind the boot gate. To wait for what a write just started loading, `await settled(() => source())` (`src/ui/action.ts`): it waits the load out, for a deferred source too, and rejects with the source's error. A wait that can outlive its component passes an abort signal as its second argument, aborted in a body-level `onCleanup`; the promise then rejects with the signal's reason.

Search as you type: the input's text is a draft signal; a `useDebounced` setter (`src/ui/debounce.ts`) commits the term; a memo trims it; the results are a `createDeferred` that returns `[]` synchronously for a short term.

## Changing data

A mutation is an `action` over a generator, called from an event handler:

```ts
const [lists, setLists] = createOptimisticStore(() => fetchLists(category()), [])
const [saving, setSaving] = createOptimistic(false)

const setVisibility = action(function* (slug: string, hidden: boolean) {
  setSaving(true)
  setLists((draft) => {
    const row = draft.find((list) => list.slug === slug)
    if (row) row.hidden = hidden
  })
  yield api.setVisibility(slug, hidden)
  yield reloaded(lists)
})
```

- `yield` each promise. Code after a plain `await` has left the transaction: its optimistic writes vanish and its ordinary writes land at the wrong time. A result you use: `const saved = yield* call(api.save(draft))` (`src/ui/action.ts`). A bare `yield promise` is for a result you ignore.
- Tentative state lives in `createOptimistic`/`createOptimisticStore`; it reverts by itself when the action settles, so there is no rollback code. A plain store write inside an action is durable.
- "Saving…" is a co-written `createOptimistic(false)` flag or a `pending` field on the optimistic row, never `isPending` and never a hand-rolled `saving` signal with `try`/`finally`.
- Reload the views the server changed as the action's last step with `yield reloaded(a, b)`: the saving flag stays up until the fresh data is on screen and the action's other writes land with it. Never `yield refresh(x)`: a failed reload would throw into the generator and read as a failed save.
- Ordinary writes in an action are held until it completes, and so is every write made in the same synchronous frame as the action call. Do not clear an alert that way: mask it with the action's optimistic busy flag (`createNotice` in the admin). Close or clear things in an earlier frame, or with `onFlush`.
- A signal the action has written is held for everyone: a handler's later write to it does not show until the action completes. If the user keeps working during the request, write the durable result once, after the last `yield`.
- A handler that writes such a signal while the action is in flight has its whole frame held with it, the unrelated writes included, and the action's own reads after a `yield` do not see them. So a check inside the action cannot notice that the user picked another list or closed the dialog in the meantime. Lock the surface that started the save until it has answered instead (disable the picker, make the dialog not dismissable, disable the controls that edit what is being saved), and keep handlers away from what the action wrote: `Notice.clear()` does nothing while its action is in flight.
- Compute what the action needs in the handler and pass it in. Inside an action a read still lags a write, and an input written there cannot be waited on.
- An action never opens a prompt or dialog: the write that opens it is held and the action waits forever. Gather the answers in a plain `async` handler, then call the action with them.
- A failed action does not reach `<Errored>`. Catch the expected failure in the generator, or `.catch()` at the call site, and write the worded message to the signal or notice the UI shows. An action promise is never left to reject unhandled.
- Never call an action from a component body, a memo or an effect compute, and never `flush()` inside one.
- An action outlives the component that started it. Its writes after a `yield` then land on state nothing shows, which is harmless; what it must not do is act on a subject that could have changed under it, which the lock above rules out.
- A long-running job reported over a stream (sync, build, cache refresh) is not an action: it is started from a handler and its callbacks write plain signals. An action would hold those writes.
- A save whose in-flight state is durable and read by the code that handles the edits made meanwhile (the list editor's: what was sent is frozen in the model) is not an action either. Publish that state from the handler, await the request in the same plain `async` function, and write the result once.

## Writes and timing

Writes are staged until the microtask flush: `setX(1); x()` still answers the old value.

- **Return, do not read back.** A handler or helper that computes a new value returns it or passes it on. Nothing writes a signal and then reads it, directly or through a memo, in the same frame.
- Use the updater form (`setX((prev) => …)`) when the next value depends on the last. The updater runs at once, sees writes made earlier in the same frame, and the setter returns the new value; `latest()` does not see a staged write.
- No writes in a component body, a memo or an effect compute (`REACTIVE_WRITE_IN_OWNED_SCOPE`). `ownedWrite` is not a way out. State that arrives with a navigation is the store's initial value, or is written by the navigation handler.
- Writes in one synchronous frame land together, and if one of them starts async work the rest are held with it. To land a write on its own (close a menu before calling a callback that navigates), use `onFlush(() => setOpen(false))` in the handler. Not `queueMicrotask`, not `setTimeout`.
- `flush()` is for an imperative DOM boundary (measure right after a write) and for tests. Never in an action, an effect or `onSettled`.
- Store setters mutate the draft's leaves (`draft.items.push(x)`, `draft.user.name = name`); do not rebuild containers (`IMMUTABLE_UPDATE_IN_STORE`). Merge server data with `reconcile(data, 'id')(draft.items)`.

## The editor

The list editors keep their working state outside the reactive graph. `src/editor/editor-model.ts` is a plain module with no Solid imports: it owns the loaded baseline, the working data, the change log and undo stack, the placeholders its new lines carry until a save gives them their `&N`, section order and category baselines, the list's default labels and its custom art. Its save and art halves live beside it in `editor-save.ts` and `editor-art.ts`. Every operation (load, edit, undo, import, discard, save-begin, save-settle) takes a state and returns the next state plus what happened (the change, a refusal, the lines that went away). It is unit-tested under `bun test`.

`useEditor` is the adapter. The host owns which list is selected and passes an `EditorSelection`: a list picked from the host's own, with the selector's items (the admin), or one list fixed for the editor's life (the public site). The loaded list is an async memo keyed by that slug (`createListSource`); the session is a writable derivation over it, `createSignal(() => createEditorState(source()))`, so a new load replaces it. Handlers change it only through `editor.transact((tx) => …)`, which runs the gesture against the state as the last write left it and publishes once with the updater form; a handler that only needs to look uses `editor.read(fn)`. A transaction's `keep` option decides from the gesture's result whether to keep what it did; answering false leaves the state as it was, so a gesture of several steps lands whole or not at all. A callback that answers later than the gesture that opened it (a dialog's confirm, a picker's choice) runs through `editor.boundTransact()`, taken when the gesture opens it: it is bound to the list as it stood then, and at call time it runs nothing (`not-run`) and shows the editor's error status when another load, another selected list or a save the editor cannot follow (one that combined lines) has come between. A new line gets its `&N` from a save while such a callback is open, so a gesture looks a line up by `tx.currentId(id)`, never by the id it was handed. A transaction callback touches only its `tx`: no setters, no prompts, nothing asynchronous. Controllers and components decide from an operation's **return value**; they never write and then read `editor.data()`. The save is a plain `async` handler, not an action. `beginSave` publishes what is being sent (the list stays editable, and the model freezes the sent changes until the answer), the handler awaits the commit and the art writes, and `settleSave` writes the result once, against the session as the last edit left it. An action would hold the begin write and every edit made while the request is out. A reload (a discard in place, the re-read a save the editor cannot follow owes, the re-read after a write from outside the editor: `rereadFromDisk`, after a header bulk action) is a re-ask of the list source: `affects(source)` then `reloaded(source)`, started from `onFlush` as the handler's last step. A line a gesture ends leaves the app's selection in the publishing frame, through the controller's `linesEnded` hook, and a line a save gives its `&N` keeps its place there through `linesRenamed`.

Everything that reads the session renders inside `EditorShell`'s boundary, the host's own dialogs included (the `overlays` slot). Only the list selector sits outside, and one reader: the public edit frame (`src/site/editor/EditViewFrame.tsx`) reads the session above the editor's boundary, which is sound only because the public editors' list source answers synchronously and never pends or fails. The dialog state the editor holds (its own dialogs, the change-printing flow, the text prompt, the swap wizard's request, the page's card modal) is a writable derivation keyed on the selection, so another list starts with every dialog closed. A dialog a host renders in the `overlays` slot is created per load and records the load it is open on; its answer is adopted, and its close applies, only for that load. A dialog the editor opens at the app root (a move, label, language, printing or custom-art dialog) goes through `editor.prompts`, never the app's host read in the component: the editor's disposal dismisses it, and an opener waiting on its answer is told through `onDismiss`.

## Other rules that apply here

- Every string a person reads goes through `t()` (see AGENTS.md, Localization).
- Colours and other style values are theme variables (`src/site/theme-vars-metadata.ts`), never literals.
- Object types are named (`type`/`interface`), including props and context values.
