import { describe, test, expect, afterEach, beforeEach } from 'bun:test'
import {
  apiActive,
  apiBase,
  apiDegraded,
  apiUrl,
  dataConnection,
  dataUrl,
  detailPath,
  detailUrl,
  isApiActive,
  normalizeApiBase,
  reportDataFetchError,
  resetApiBase,
  setApiBase,
  shouldDegrade,
} from '../../../src/list-view/api-base'

const abort = (): DOMException => new DOMException('aborted', 'AbortError')

describe('api-base URL builders', () => {
  test('normalizeApiBase trims trailing slashes and reads null and undefined as static', () => {
    expect(normalizeApiBase('https://api.example.com//')).toBe('https://api.example.com')
    expect(normalizeApiBase('')).toBe('')
    expect(normalizeApiBase(null)).toBeNull()
    expect(normalizeApiBase(undefined)).toBeNull()
  })

  test('isApiActive is true for same-origin and remote, false for static', () => {
    expect(isApiActive(null)).toBeFalse()
    expect(isApiActive('')).toBeTrue()
    expect(isApiActive('https://api.example.com')).toBeTrue()
  })

  test('dataUrl stays relative for static and same-origin, prefixed for a remote base', () => {
    expect(dataUrl(null, 'index.json')).toBe('index.json')
    expect(dataUrl('', 'index.json')).toBe('index.json')
    expect(dataUrl('https://api.example.com', 'index.json')).toBe(
      'https://api.example.com/index.json',
    )
  })

  test('apiUrl is root-relative same-origin and absolute for a remote base', () => {
    expect(apiUrl('', 'api/autocomplete?q=x')).toBe('/api/autocomplete?q=x')
    expect(apiUrl('http://localhost:3000', 'api/autocomplete?q=x')).toBe(
      'http://localhost:3000/api/autocomplete?q=x',
    )
  })

  test('detailPath maps each list type; detailUrl applies the base', () => {
    expect(detailPath('deck', 'my-deck')).toBe('decks/my-deck.json')
    expect(detailPath('collection', 'binder')).toBe('collections/binder.json')
    expect(detailPath('wanted', 'wants')).toBe('wanted/wants.json')
    expect(detailUrl(null, 'deck', 'my-deck')).toBe('decks/my-deck.json')
    expect(detailUrl('https://api.example.com', 'deck', 'my-deck')).toBe(
      'https://api.example.com/decks/my-deck.json',
    )
  })

  test('shouldDegrade only for a real failure against a remote base', () => {
    expect(shouldDegrade(null, new Error('static'))).toBeFalse()
    expect(shouldDegrade('', new Error('same-origin'))).toBeFalse()
    expect(shouldDegrade('https://api.example.com', new Error('down'))).toBeTrue()
    expect(shouldDegrade('https://api.example.com', abort())).toBeFalse()
  })
})

describe('api-base module state', () => {
  beforeEach(() => {
    resetApiBase()
  })

  // Module-level signals survive across test files in one process; leave the
  // static default behind for whoever runs next.
  afterEach(() => {
    resetApiBase()
  })

  test('setApiBase normalizes trailing slashes off the base', () => {
    setApiBase('https://api.example.com//')
    expect(apiBase()).toBe('https://api.example.com')
  })

  test('dataConnection carries the base in force and reports through the module', () => {
    setApiBase('https://api.example.com')
    const connection = dataConnection()
    expect(connection.base).toBe('https://api.example.com')

    connection.reportFailure(new Error('network down'))
    expect(apiDegraded()).toBeTrue()
    // A connection read earlier keeps the base it was read with; a new read sees the degrade.
    expect(connection.base).toBe('https://api.example.com')
    expect(dataConnection().base).toBeNull()
  })

  test('reportDataFetchError degrades only for a remote base, one-way', () => {
    reportDataFetchError(new Error('static mode'))
    expect(apiDegraded()).toBeFalse()

    setApiBase('')
    reportDataFetchError(new Error('same-origin'))
    expect(apiDegraded()).toBeFalse()
    expect(apiActive()).toBeTrue()

    setApiBase('https://api.example.com')
    reportDataFetchError(new Error('network down'))
    expect(apiDegraded()).toBeTrue()
    expect(apiBase()).toBeNull()

    // One-way: later errors keep the degraded static state.
    reportDataFetchError(new Error('again'))
    expect(apiBase()).toBeNull()
  })

  test('aborts never degrade', () => {
    setApiBase('https://api.example.com')
    reportDataFetchError(abort())
    expect(apiDegraded()).toBeFalse()
    expect(apiBase()).toBe('https://api.example.com')
  })
})
