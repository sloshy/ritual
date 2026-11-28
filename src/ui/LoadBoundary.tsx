import type { JSX } from '@solidjs/web'
import { createSignal, Errored, Loading } from 'solid-js'
import { LoadFailed, type LoadFailedProps } from './LoadFailed'
import { LoadingSpinner } from './LoadingSpinner'

/**
 * A value that names what a boundary is loading. Never an accessor: pass
 * `slug()`, not `slug` (a function here would be tracked by nothing, and the
 * boundary would never show its fallback for a new subject).
 */
export type LoadKey = string | number | boolean | null | undefined | readonly LoadKey[]

/** Props of {@link LoadBoundary}. */
export type LoadBoundaryProps = {
  /** Forwarded to `<Loading on>`: pass the subject's key value (`on={props.slug}`) to show the fallback again for a new subject. */
  on?: LoadKey
  /** Loading fallback. `<LoadingSpinner />` when omitted; pass `null` for none. */
  fallback?: JSX.Element
  /** `LoadFailed`'s `messageKey`. */
  failedKey?: LoadFailedProps['messageKey']
  /** `LoadFailed`'s `class`. */
  failedClass?: LoadFailedProps['class']
  children: JSX.Element
}

/**
 * `<Loading>` around `<Errored>` with the shared fallbacks. `Loading` is the
 * outer one and each retry is in its `on`, so Try again shows the loading
 * fallback instead of leaving the error text up.
 */
export function LoadBoundary(props: LoadBoundaryProps): JSX.Element {
  const [attempt, setAttempt] = createSignal(0)
  // One read of the prop per fallback shown: a JSX prop builds its element on every read.
  const fallback = (): JSX.Element => {
    const given = props.fallback
    return given === undefined ? <LoadingSpinner /> : given
  }
  return (
    <Loading on={[props.on, attempt()]} fallback={fallback()}>
      <Errored
        fallback={(error, reset) => (
          <LoadFailed
            error={error()}
            messageKey={props.failedKey}
            class={props.failedClass}
            onRetry={() => {
              setAttempt((n) => n + 1)
              reset()
            }}
          />
        )}
      >
        {props.children}
      </Errored>
    </Loading>
  )
}
