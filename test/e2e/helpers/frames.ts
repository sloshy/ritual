import type { Page } from '@playwright/test'

/** The page-side hook {@link holdFrames} installs. */
type HeldFramesWindow = Window & { __runFrames: () => void }

/**
 * Queue `requestAnimationFrame` callbacks instead of running them, so a test can
 * hold the page inside a deferral. Must be installed before navigation.
 */
export async function holdFrames(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const queued: FrameRequestCallback[] = []
    window.requestAnimationFrame = (callback) => queued.push(callback)
    window.cancelAnimationFrame = (handle) => {
      queued[handle - 1] = () => {}
    }
    Object.assign(window, { __runFrames: () => queued.splice(0).forEach((cb) => cb(0)) })
  })
}

/** Run every held frame callback, plus the task each one schedules. */
export async function releaseFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        ;(window as unknown as HeldFramesWindow).__runFrames()
        setTimeout(resolve, 0)
      }),
  )
}

/**
 * Run every held frame callback, let the microtasks they queued run (a Solid
 * update flushes in one), and count the elements matching `selector` before any
 * task can run: what the page holds at the end of the frame, before the tasks
 * the callbacks scheduled.
 */
export async function runFramesOnly(page: Page, selector: string): Promise<number> {
  return page.evaluate(async (query) => {
    ;(window as unknown as HeldFramesWindow).__runFrames()
    for (let turn = 0; turn < 5; turn++) await Promise.resolve()
    return document.querySelectorAll(query).length
  }, selector)
}

/**
 * Resolve after `frames` animation frames in the page. An absence bound tied
 * to a known mechanism: use it only where the write being ruled out would land
 * within that many frames of an event the test has already observed (a
 * reactive flush, a one-frame highlight), and say which in a comment. It is no
 * substitute for waiting on something the page shows. It never resolves under
 * {@link holdFrames}, which queues the frames it counts.
 */
export async function afterFrames(page: Page, frames: number): Promise<void> {
  await page.evaluate(
    (count) =>
      new Promise<void>((resolve) => {
        const step = (left: number): void => {
          if (left === 0) resolve()
          else requestAnimationFrame(() => step(left - 1))
        }
        step(count)
      }),
    frames,
  )
}
