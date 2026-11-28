import type { JSX } from '@solidjs/web'

/** The centred page spinner, the default loading fallback of `LoadBoundary`. */
export function LoadingSpinner(): JSX.Element {
  return (
    <div class="loading-container">
      <div class="loading-spinner" />
    </div>
  )
}
