/**
 * The ports and worker count of one Playwright run, read from the environment
 * so two checkouts (git worktrees) can run `bun run test:e2e` side by side:
 *
 *   RITUAL_E2E_SITE_PORT=3466 RITUAL_E2E_ADMIN_PORT=8466 bun run test:e2e
 *
 * `playwright.config.ts` is evaluated by the runner and by every worker, and
 * the workers inherit the runner's environment, so every process of a run
 * reads the same values here.
 */

const SITE_PORT_ENV = 'RITUAL_E2E_SITE_PORT'
const ADMIN_PORT_ENV = 'RITUAL_E2E_ADMIN_PORT'
const WORKERS_ENV = 'RITUAL_E2E_WORKERS'

const DEFAULT_SITE_PORT = 3456
const DEFAULT_ADMIN_PORT = 8456

/** A TCP port from `name`, or `fallback` when unset. Anything but an integer in 1–65535 throws. */
function readPort(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const port = Number(raw)
  if (!/^\d+$/.test(raw.trim()) || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(
      `${name} must be an integer port between 1 and 65535, got ${JSON.stringify(raw)}`,
    )
  }
  return port
}

/** The port `serve` listens on for the public-site project. */
export const SITE_PORT: number = readPort(SITE_PORT_ENV, DEFAULT_SITE_PORT)
/** The port `admin` listens on for the admin projects. */
export const ADMIN_PORT: number = readPort(ADMIN_PORT_ENV, DEFAULT_ADMIN_PORT)

if (SITE_PORT === ADMIN_PORT) {
  throw new Error(`${SITE_PORT_ENV} and ${ADMIN_PORT_ENV} must differ (both are ${SITE_PORT})`)
}

export const SITE_URL = `http://localhost:${SITE_PORT}`
export const ADMIN_URL = `http://localhost:${ADMIN_PORT}`

/**
 * The worker count: `RITUAL_E2E_WORKERS` (a positive integer, or a percentage
 * of the cores such as `50%`) when set, else 4 on CI and Playwright's default
 * (half the cores) locally. Cap it when two runs share a machine.
 */
export function e2eWorkers(): number | string | undefined {
  const raw = process.env[WORKERS_ENV]?.trim()
  if (raw === undefined || raw === '') return process.env.CI ? 4 : undefined
  if (/^[1-9]\d*$/.test(raw)) return Number(raw)
  if (/^[1-9]\d*%$/.test(raw)) return raw
  throw new Error(
    `${WORKERS_ENV} must be a positive integer or a percentage such as 50%, got ${JSON.stringify(raw)}`,
  )
}
