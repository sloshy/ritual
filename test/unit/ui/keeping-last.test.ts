import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { keepingLast } from '../../../src/ui/keeping-last'
import { SyncMessageError, syncMessage } from '../../../src/sync/message'
import { rejectionOf } from '../../helpers/rejection'

describe('keepingLast', () => {
  const consoleError = spyOn(console, 'error').mockImplementation(() => {})
  afterEach(() => consoleError.mockClear())

  const worded = new SyncMessageError(syncMessage('ui.load.failed'))

  test('a load that succeeds answers the fresh value, with or without a last one', async () => {
    const compute = keepingLast(() => Promise.resolve('fresh'))
    expect(await compute()).toBe('fresh')
    expect(await compute('last')).toBe('fresh')
  })

  test('the first load throws its failure', async () => {
    const compute = keepingLast<string>(() => Promise.reject(worded))
    expect(await rejectionOf(compute())).toBe(worded)
    expect(consoleError).not.toHaveBeenCalled()
  })

  test('a failed re-ask answers the last value and logs nothing for a worded failure', async () => {
    const compute = keepingLast<string>(() => Promise.reject(worded))
    expect(await compute('last')).toBe('last')
    expect(consoleError).not.toHaveBeenCalled()
  })

  test('a failed re-ask logs a failure from outside the request layer', async () => {
    const bug = new TypeError('not a request failure')
    const compute = keepingLast<string>(() => Promise.reject(bug))
    expect(await compute('last')).toBe('last')
    expect(consoleError).toHaveBeenCalledTimes(1)
    expect(consoleError).toHaveBeenCalledWith(bug)
  })

  test('an aborted re-ask answers the last value and logs nothing', async () => {
    const compute = keepingLast<string>(() =>
      Promise.reject(new DOMException('aborted', 'AbortError')),
    )
    expect(await compute('last')).toBe('last')
    expect(consoleError).not.toHaveBeenCalled()
  })
})
