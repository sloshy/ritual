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

- **Lint**: `eslint-plugin-solid`'s `v2` config runs over the web sources as part of `bun run lint`.
- **Dev diagnostics fail the e2e suite.** The Playwright servers build the apps with Solid's development build, which prints `[CODE] message` to the console. Every spec imports `test` from `test/e2e/helpers/test.ts`, whose fixture fails a test that printed a diagnostic or threw an uncaught page error. Fix the cause. Never silence a code with `untrack`, `ownedWrite`, a deferred write or an allowlist entry.
- **Reactive behaviour is tested in Playwright.** `bun test` resolves `solid-js` to its server build: effects never run and memos do not recompute. Unit tests cover the plain modules the UI is built on (the editor model, parsers, filters, sorters), never signals or components.

## Where state lives

Ask in this order and stop at the first yes.

| Question                                          | Home                                                                                                                                         |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Should a shared link or a reload reproduce it?    | The URL hash (`src/site/list-view-url.ts`, `src/admin/site/routing.ts`).                                                                     |
| Does the server or a built file own it?           | An async memo or a store created from a function. The client holds a view, not a copy. Change it through an action, then `refresh` the view. |
| Does one component read and write it?             | A signal or store in that component.                                                                                                         |
| Do nearby components need it?                     | Their common parent, passed down as props.                                                                                                   |
| Do distant components, or the whole app, need it? | A store created in a provider and read with `useContext`. App-wide providers sit at the app root.                                            |

Module scope holds constants and `createContext` calls, nothing reactive. No `createSignal`, `createStore`, `createMemo` or `createEffect` runs while a module loads. A plain (non-reactive) module variable is fine for something set once before the first render and never changed.

Contexts that carry state are default-less (`createContext<T>()`), so a missing provider throws; do not wrap `useContext` in a hook that re-checks. A context gets a default only when the default is a real, inert fallback. Pass stores, accessors and functions in `value`, never a value read at provider setup.

Plain helper modules (resolvers, formatters, fetchers) do not reach for app state. They take what they need as arguments or accessors.

## Derive before you sync

Before writing `createEffect`, go down this list and stop at the first that fits:

1. A plain function, when the value is cheap and read in one place.
2. `createMemo`, when it is shared, costly, or needs an equality gate.
3. An async memo, a store created from a function, or a projection, when the value comes from a request.
4. A writable derivation, `createSignal(() => source())`, when local state starts from, or resets with, something else: a draft seeded from a prop, a dialog field that clears when its subject changes. Remounting with `<Show keyed>` is the other way to reset a subtree.
5. The event handler or action that causes the change, when "X happened, so also do Y".
6. `onSettled`, for setup that starts after the first render. Return the teardown.
7. `createEffect`, only at an imperative boundary: `localStorage`, `document`, observers, timers, focus, scroll, a third-party widget.

An effect whose apply phase writes a signal or store is a relay (`EFFECT_RELAY_TEAR`): everything reading the copy paints one flush behind everything reading the source. The only effects that write state are the ones that measure the outside world (layout, a media query, the clock).

Effects use the two-function form: the compute tracks and is pure; the apply is untracked, does the side effect and returns its cleanup. An effect never compares, so put a memo in front when the apply should run only on a real change.

For selection over many rows, use a keyed projection (`createProjection`, `draft[id] = true`), so only the two rows that changed re-render, not every row comparing itself to the selected id.

## Props, hooks and JSX

- Read props as `props.x`, where the value is used: JSX, a memo, an effect's compute, a handler. Never destructure, and never read a prop or signal at the top of a component body or at the top of a `<For>`/`<Show>`/`<Match>` callback (`STRICT_READ_UNTRACKED`).
- JSX props take values (`<Row count={count()} />`). Hooks take accessors (`useThing(() => props.id)`) and read them in their own memos and effects. A hook never takes a snapshot of something that can change.
- Never call a hook conditionally. Pass it an accessor that says whether it is active.
- `merge` and `omit` replace `mergeProps` and `splitProps`; `undefined` overrides in `merge`.
- Classes are arrays and objects: `class={['card', props.class, { active: on() }]}`. No template literals, `+`, or `.join(' ')` over conditions.
- An event handler binds once. Decide inside a stable handler; `onClick={cond() ? a : b}` never re-evaluates.
- Attributes are lowercase. A boolean is presence or absence, so ARIA and `data-*` states take the strings `'true'` and `'false'`.
- `<For>` keys by identity by default; give it `keyed={(row) => row.id}` when rows are re-fetched objects. `<For keyed={false}>` is for positional lists and `<Repeat>` for a count.
- `dynamic(() => Component)` from `@solidjs/web`, not `<Dynamic>`.
- Inputs are not controlled. Typing lives in a draft signal written from `onInput`; commit on change or submit. When a handler rejects or rewrites input, also set `event.currentTarget.value`.
- Setup that can start once the first render has settled, together with its teardown (subscribe and unsubscribe, start and stop a timer), goes in `onSettled(() => { …; return teardown })`. Teardown alone, for something created during setup, in a ref callback or later in a handler, is `onCleanup` in the body; so is the release of anything that must exist before the first render settles (a navigation guard, the router's listener). Never `onSettled(() => () => teardown)`: that teardown is registered only if the component reaches settle, and one discarded behind a `<Loading>` fallback never does.

## Reading data

A request is a derivation, not an effect.

```tsx
const detail = createMemo(() => fetchListDetail(props.listType, props.slug))

<Errored fallback={(error, reset) => <LoadFailed error={error()} onRetry={reset} />}>
  <Loading fallback={<LoadingSpinner />}>
    <ListBody detail={detail()} />
  </Loading>
</Errored>
```

- **Fetchers throw.** They return the data or throw an `Error` whose message is already worded with `t()`. No `{ ok: false }` results, no `null` for "failed".
- **No hand-rolled request state.** No `loading`/`failed` signals, no request counters, generation numbers or `refreshKey`s, no `AbortController` kept only to ignore a stale answer. A superseded run's result is dropped by Solid.
- **Read every reactive input before the first `await`.** A read after it is not tracked.
- **Cancel only when the request is worth cancelling**: `onCleanup(() => controller.abort())`, registered before the first `await`.
- **Never `try`/`catch` around a reactive read** (`CAUGHT_REACTIVE_READ`); a pending read throws on purpose.
- **Fetch high, block low.** Create the memo where every reader can reach it; put `<Loading>` as low as the layout allows, around the part that actually reads the value. Do not read the same async value both inside and outside its boundary (`LOADING_ON_OUTSIDE_HOLD`).
- **Reload with `refresh(source)`** from a handler, an action or an effect's apply. It is quiet; write `affects(source)` first when the reload should read as pending.
- **Lists that are re-fetched keep row identity**: `createProjection(async () => rows, [], { key: 'id' })` or `createStore(fn, seed)`, not a memo of fresh objects.

After the first value, a change to an input **holds** the screen until the new data is ready. That is the default, and every held update must be acknowledged (`SILENT_HOLD`). Choose per fetch what the user sees while it is in flight:

| The user should see                                          | Use                                                                                                 |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| The old content, dimmed, until the new is ready              | The default hold, plus `isPending(() => data())` on the content.                                    |
| The control they touched move now                            | `latest(input)` on the control (the tab, the search box, the picker), a plain read for the content. |
| A placeholder for a new subject (another list, another card) | `<Loading on={key()}>` around that content.                                                         |
| The rest of the page move on while one panel catches up      | `createDeferred` for that panel's data, `isPending` to dim it.                                      |

`isPending` reports a change in flight, not a first load and not a "saving" state.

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
  refresh(lists)
})
```

- `yield` each promise. Code after a plain `await` has left the transaction: its optimistic writes vanish and its ordinary writes land at the wrong time.
- Tentative state lives in `createOptimistic`/`createOptimisticStore`; it reverts by itself when the action settles, so there is no rollback code. A plain store write inside an action is durable.
- "Saving…" is a co-written `createOptimistic(false)` flag or a `pending` field on the optimistic row, never `isPending` and never a hand-rolled `saving` signal with `try`/`finally`.
- `refresh` the views the server changed, after the `yield`, in the generator (not inside an async helper).
- A failed action does not reach `<Errored>`. Catch the expected failure in the generator, or `.catch()` at the call site, and write the worded message to the signal or status the UI shows. An action promise is never left to reject unhandled.
- Never call an action from a component body, a memo or an effect compute, and never `flush()` inside one.
- An action outlives the component that started it. Guard a step after a `yield` that only makes sense for the list it started on.

## Writes and timing

Writes are staged until the microtask flush: `setX(1); x()` still answers the old value.

- **Return, do not read back.** A handler or helper that computes a new value returns it or passes it on. Nothing writes a signal and then reads it, directly or through a memo, in the same frame.
- Use the updater form (`setX((prev) => …)`) when the next value depends on the last.
- No writes in a component body, a memo or an effect compute (`REACTIVE_WRITE_IN_OWNED_SCOPE`). `ownedWrite` is not a way out.
- Writes in one synchronous frame land together, and if one of them starts async work the rest are held with it. To land a write on its own (close a menu before calling a callback that navigates), use `onFlush(() => setOpen(false))` in the handler. Not `queueMicrotask`, not `setTimeout`.
- `flush()` is for an imperative DOM boundary (measure right after a write) and for tests. Never in an action, an effect or `onSettled`.
- Store setters mutate the draft's leaves (`draft.items.push(x)`, `draft.user.name = name`); do not rebuild containers (`IMMUTABLE_UPDATE_IN_STORE`). Merge server data with `reconcile(data, 'id')(draft.items)`.

## The editor

The list editors keep their working state outside the reactive graph. `src/editor/editor-model.ts` is a plain module with no Solid imports: it owns the loaded baseline, the working data, the change log and undo stack, the id pool, section order and category baselines, and the save bookkeeping. Every operation (load, edit, undo, import, discard, save-begin, save-settle) takes a state and returns the next state plus what happened (the change, a refusal, the lines that went away). It is unit-tested under `bun test`.

`useEditor` is the adapter: it holds one reactive snapshot of the model, publishes each operation's result with one write, loads the list through an async memo keyed by slug, and saves through an action. Controllers and components decide from an operation's **return value**; they never write and then read `editor.data()` to find out what happened.

## Other rules that apply here

- Every string a person reads goes through `t()` (see AGENTS.md, Localization).
- Colours and other style values are theme variables (`src/site/theme-vars-metadata.ts`), never literals.
- Object types are named (`type`/`interface`), including props and context values.
