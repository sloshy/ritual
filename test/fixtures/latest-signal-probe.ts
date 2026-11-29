/**
 * Run by `test/integration/latest-signal.test.ts` under `bun --conditions=browser`,
 * so `solid-js` is Solid's client reactive core, where a write shows to plain
 * reads only after the flush. Prints what each read answered, as JSON.
 */
import { action, createMemo, createOptimistic, createRoot, createSignal, flush } from 'solid-js'
import { createLatestSignal } from '../../src/ui/latest-signal'

/** Each read the probe makes, by name. */
export type LatestSignalProbe = {
  latestBeforeFlush: number
  plainBeforeFlush: number
  memoBeforeFlush: number
  memoAfterFlush: number
  chained: readonly string[]
  clearedReturn: number | undefined
  clearedRead: number | undefined
  /** Written after an action's last `yield`, read in the stack that resumed it. */
  afterYield: ActionReads
  /** The control: written before the `yield`, read while the action holds it. */
  beforeYield: ActionReads
}

/** The reads the synchronous part of the probe makes. */
type SyncReads = Omit<LatestSignalProbe, 'afterYield' | 'beforeYield'>

const syncReads = createRoot((dispose): SyncReads => {
  const [latest, setLatest] = createLatestSignal<number>(1)
  const [plain, setPlain] = createSignal(1)
  const doubled = createMemo(() => latest() * 2)
  setLatest(5)
  setPlain(5)
  const latestBeforeFlush = latest()
  const plainBeforeFlush = plain()
  const memoBeforeFlush = doubled()
  flush()
  const memoAfterFlush = doubled()

  const [items, setItems] = createLatestSignal<readonly string[]>([])
  setItems((prev) => [...prev, 'a'])
  setItems((prev) => [...prev, 'b'])

  const [maybe, setMaybe] = createLatestSignal<number | undefined>(3)
  const clearedReturn = setMaybe()
  const result: SyncReads = {
    latestBeforeFlush,
    plainBeforeFlush,
    memoBeforeFlush,
    memoAfterFlush,
    chained: items(),
    clearedReturn,
    clearedRead: maybe(),
  }
  dispose()
  return result
})

/** A thenable an action yields, resumed by hand so the reads can share its stack. */
type ManualThenable = { then: (onFulfilled: () => void) => void; resume: () => void }

function manualThenable(): ManualThenable {
  let resolve: (() => void) | null = null
  return {
    then: (onFulfilled) => {
      resolve = onFulfilled
    },
    resume: () => resolve?.(),
  }
}

/** Where the action under probe writes the latest signal: before its `yield`, or after it. */
type WritePosition = 'before-yield' | 'after-yield'

/** One action's reads: the accessor, a memo over it, and the optimistic flag it raised. */
type ActionReads = { latest: number; memo: number; busy: boolean }

/**
 * An action that raises a `createOptimistic(false)` flag first, as the admin
 * dialogs' notice does, and writes the latest signal before or after its one
 * `yield` of a hand-resumed thenable. The first slice is flushed; the reads
 * then follow with no further flush, in the stack that resumed the action for
 * a write after the `yield` (the action has landed), and while the action is
 * still parked for a write before it (the action holds it).
 */
function actionReads(position: WritePosition): ActionReads {
  return createRoot((dispose): ActionReads => {
    const [latest, write] = createLatestSignal<number>(1)
    const tripled = createMemo(() => latest() * 3)
    const [busy, setBusy] = createOptimistic(false)
    const gate = manualThenable()
    const act = action(function* () {
      setBusy(true)
      if (position === 'before-yield') write(7)
      yield gate
      if (position === 'after-yield') write(7)
    })
    tripled()
    busy()
    void act()
    flush()
    if (position === 'after-yield') gate.resume()
    const reads: ActionReads = { latest: latest(), memo: tripled(), busy: busy() }
    if (position === 'before-yield') gate.resume()
    dispose()
    return reads
  })
}

const probe: LatestSignalProbe = {
  ...syncReads,
  afterYield: actionReads('after-yield'),
  beforeYield: actionReads('before-yield'),
}
console.log(JSON.stringify(probe))
