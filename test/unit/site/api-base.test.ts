import { describe, test, expect } from 'bun:test'
import {
  apiUrl,
  dataUrl,
  detailPath,
  detailUrl,
  isApiActive,
  isRemoteBase,
  normalizeApiBase,
  shouldDegrade,
} from '../../../src/list-view/api-base'

const abort = (): DOMException => new DOMException('aborted', 'AbortError')

describe('api-base URL builders', () => {
  test('normalizeApiBase trims trailing slashes and reads an absent base as static', () => {
    expect(normalizeApiBase('https://api.example.com//')).toBe('https://api.example.com')
    expect(normalizeApiBase('')).toBe('')
    // A bare slash is the same-origin API.
    expect(normalizeApiBase('/')).toBe('')
    expect(normalizeApiBase(undefined)).toBeNull()
  })

  test('isRemoteBase is true only for a separately hosted API', () => {
    expect(isRemoteBase(null)).toBeFalse()
    expect(isRemoteBase('')).toBeFalse()
    expect(isRemoteBase('https://api.example.com')).toBeTrue()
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

  test('apiUrl is root-relative for static and same-origin, absolute for a remote base', () => {
    expect(apiUrl(null, 'api/buylist/quotes')).toBe('/api/buylist/quotes')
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
    expect(detailUrl('', 'deck', 'my-deck')).toBe('decks/my-deck.json')
    expect(detailUrl('https://api.example.com', 'deck', 'my-deck')).toBe(
      'https://api.example.com/decks/my-deck.json',
    )
  })

  test('shouldDegrade only for a real failure against a remote base', () => {
    expect(shouldDegrade(null, new Error('static'))).toBeFalse()
    expect(shouldDegrade('', new Error('same-origin'))).toBeFalse()
    expect(shouldDegrade('https://api.example.com', new Error('down'))).toBeTrue()
    expect(shouldDegrade('https://api.example.com', abort())).toBeFalse()
    // A timed-out request is a real failure, not an abort the app asked for.
    expect(
      shouldDegrade('https://api.example.com', new DOMException('timed out', 'TimeoutError')),
    ).toBeTrue()
  })
})
