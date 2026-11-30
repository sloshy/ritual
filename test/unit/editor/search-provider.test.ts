import { afterEach, describe, expect, test } from 'bun:test'
import { createApiSearchProvider } from '../../../src/editor/search-provider'
import { HttpStatusError } from '../../../src/list-view/fetch-json'
import { rejectionOf } from '../../helpers/rejection'
import { stubFetch, type StubbedFetch } from '../../helpers/stub-fetch'

/** The admin editor's search provider over `/api/autocomplete` and `/api/card-printings`. */

let stubbed: StubbedFetch | undefined

afterEach(() => {
  stubbed?.restore()
  stubbed = undefined
})

describe('createApiSearchProvider', () => {
  test.each([
    ['autocomplete', (): Promise<unknown> => createApiSearchProvider().autocomplete('bolt')],
    ['printings', (): Promise<unknown> => createApiSearchProvider().printings('Lightning Bolt')],
  ])('%s rejects with the status on an error answer', async (_, run) => {
    stubbed = stubFetch({ '/api/': () => Response.json({ success: false }, { status: 500 }) })

    const error = await rejectionOf(run())
    expect(error).toBeInstanceOf(HttpStatusError)
    expect((error as HttpStatusError).status).toBe(500)
  })

  test('a printings refusal with an OK status still rejects, with that status', async () => {
    stubbed = stubFetch({
      '/api/': () => Response.json({ success: false, printings: [], message: 'Refused.' }),
    })

    const error = await rejectionOf(createApiSearchProvider().printings('Lightning Bolt'))
    expect(error).toBeInstanceOf(HttpStatusError)
    expect((error as HttpStatusError).status).toBe(200)
  })

  test('asks with the session cookie', async () => {
    stubbed = stubFetch({
      '/api/autocomplete': () => Response.json({ success: true, names: [] }),
      '/api/card-printings': () => Response.json({ success: true, printings: [] }),
    })
    const provider = createApiSearchProvider()

    await provider.autocomplete('bolt')
    await provider.printings('Lightning Bolt')
    expect(stubbed.sent.map((request) => request.init?.credentials)).toEqual([
      'same-origin',
      'same-origin',
    ])
  })
})
