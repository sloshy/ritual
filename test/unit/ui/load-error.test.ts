import { describe, expect, test } from 'bun:test'
import { SyncMessageError, syncMessage } from '../../../src/sync/message'
import { asLoadError, LoadError } from '../../../src/ui/load-error'

describe('LoadError', () => {
  test('is a SyncMessageError carrying its key unrendered, worded in `message`', () => {
    const error = new LoadError('ui.load.failed')
    expect(error).toBeInstanceOf(SyncMessageError)
    expect(error.name).toBe('LoadError')
    expect(error.message).toBe('Failed to load data.')
    expect(error.syncMessage).toEqual({
      message: 'Failed to load data.',
      messageKey: 'ui.load.failed',
    })
  })

  test('keeps its cause', () => {
    const cause = new TypeError('network down')
    expect(new LoadError('ui.load.failed', cause).cause).toBe(cause)
  })

  test('has no own `cause` when none is given', () => {
    expect('cause' in new LoadError('ui.load.failed')).toBe(false)
  })
})

describe('asLoadError', () => {
  test('passes an abort through untouched', () => {
    const abort = new DOMException('stopped', 'AbortError')
    expect(asLoadError(abort, 'ui.load.failed')).toBe(abort)
  })

  test.each([
    ['an existing LoadError', new LoadError('ui.load.retry')],
    [
      'another error that carries its own message',
      new SyncMessageError(syncMessage('ui.load.retry')),
    ],
  ])('passes %s through untouched', (_, existing) => {
    expect(asLoadError(existing, 'ui.load.failed')).toBe(existing)
  })

  test.each([
    ['an Error', new Error('HTTP 500')],
    ['a timeout, which is not a cancellation', new DOMException('slow', 'TimeoutError')],
    ['a thrown non-Error', 'offline'],
  ])('wraps %s in a LoadError of the given key, with the original as cause', (_, original) => {
    const wrapped = asLoadError(original, 'ui.load.retry')
    if (!(wrapped instanceof LoadError)) throw new Error('expected a LoadError')
    expect(wrapped.syncMessage.messageKey).toBe('ui.load.retry')
    expect(wrapped.cause).toBe(original)
  })
})
