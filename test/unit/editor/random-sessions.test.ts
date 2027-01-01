import { expect, test } from 'bun:test'
import { expectImportsSavable, expectSessionsSound } from '../../helpers/editor-sessions'
import { WALK_TIMEOUT_MS } from '../../helpers/line-targeting-walk'

/**
 * Random deck sessions of several saves (`test/helpers/editor-sessions.ts`): what is
 * on screen is what each save writes, and the editor ends each save on the file.
 */
test(
  'a deck edited through several saves is the deck on screen after each',
  () => {
    const counts = expectSessionsSound(1500, 5)
    expect(counts.followed).toBeGreaterThan(500)
    expect(counts.combined).toBeGreaterThan(100)
    expect(counts.inFlightEdits).toBeGreaterThan(1000)
  },
  WALK_TIMEOUT_MS,
)

test(
  'what the editor takes of an imported file saves, and the editor ends on the file',
  () => {
    expect(expectImportsSavable(3000)).toBeGreaterThan(5000)
  },
  WALK_TIMEOUT_MS,
)
