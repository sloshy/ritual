import { afterEach, describe, expect, test } from 'bun:test'
import { editorList } from '../../../src/admin/site/api'
import { apiRejection } from '../../helpers/rejection'
import { stubFetch, type StubbedFetch } from '../../helpers/stub-fetch'

let stubbed: StubbedFetch | undefined

afterEach(() => {
  stubbed?.restore()
  stubbed = undefined
})

describe('editorList', () => {
  test('asks for the list by its encoded slug and hands the abort signal on', async () => {
    stubbed = stubFetch({
      '/api/deck/': () => Response.json({ success: true, deck: 'body', contentHash: 'h' }),
    })
    const controller = new AbortController()

    const body: unknown = await editorList('deck', 'a b#c', controller.signal)

    expect(body).toEqual({ success: true, deck: 'body', contentHash: 'h' })
    expect(stubbed.sent.map((request) => request.url)).toEqual(['/api/deck/a%20b%23c'])
    expect(stubbed.sent[0]?.init?.signal).toBe(controller.signal)
  })

  test('words a failure the server did not word as the editor load failure', async () => {
    stubbed = stubFetch({ '/api/wanted/': () => new Response('{}', { status: 500 }) })

    const failure = await apiRejection(editorList('wanted', 'w'))

    expect(failure.syncMessage).toMatchObject({
      messageKey: 'ui.editor.loadFailed',
      messageParams: { listType: 'wanted' },
    })
  })

  test.each([{}, { contentHash: '' }, { contentHash: 7 }])(
    'fails a body without a content hash, which no save could follow (%p)',
    async (hash) => {
      const body = { success: true, deck: 'body', ...hash }
      stubbed = stubFetch({ '/api/deck/': () => Response.json(body) })

      const failure = await apiRejection(editorList('deck', 'd'))

      // The guard's refusal of an answered body, not a request that never arrived.
      expect(failure.status).toBe(200)
      expect(failure.worded).toBe(false)
      expect(failure.body).toEqual(body)
      expect(failure.syncMessage).toMatchObject({
        messageKey: 'ui.editor.loadFailed',
        messageParams: { listType: 'deck' },
      })
    },
  )

  test("keeps the server's own wording of a failure", async () => {
    stubbed = stubFetch({
      '/api/deck/': () =>
        Response.json(
          { success: false, message: 'Deck not found', messageKey: 'admin.decks.notFound' },
          { status: 404 },
        ),
    })

    const failure = await apiRejection(editorList('deck', 'gone'))

    expect(failure.syncMessage).toMatchObject({ messageKey: 'admin.decks.notFound' })
  })

  test('fails a 200 answer whose body says it did not succeed, rather than loading it', async () => {
    stubbed = stubFetch({
      '/api/collection/': () => Response.json({ success: false, contentHash: 'h' }),
    })

    const failure = await apiRejection(editorList('collection', 'c'))

    expect(failure.syncMessage).toMatchObject({
      messageKey: 'ui.editor.loadFailed',
      messageParams: { listType: 'collection' },
    })
  })
})
