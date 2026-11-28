import { describe, expect, test } from 'bun:test'
import { HttpStatusError } from '../../../src/list-view/fetch-json'

describe('HttpStatusError', () => {
  test('carries its status, names it in its message and is named for its class', () => {
    const error = new HttpStatusError(503)
    expect(error.status).toBe(503)
    expect(error.message).toContain('503')
    expect(error.name).toBe('HttpStatusError')
  })
})
