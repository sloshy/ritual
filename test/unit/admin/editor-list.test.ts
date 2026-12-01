import { afterEach, describe, expect, test } from 'bun:test'
import { editorList } from '../../../src/admin/site/api'
import { AdminApiError } from '../../../src/admin/site/api-client'
import { stubFetch, type StubbedFetch } from '../../helpers/stub-fetch'

let stubbed: StubbedFetch | undefined

afterEach(() => {
  stubbed?.restore()
  stubbed = undefined
})

/** The body the stubbed deck route answers with. */
type DeckBody = { deck: string }

/** The failure `editorList` rejected with, narrowed to the admin client's error. */
async function failureOf(request: Promise<unknown>): Promise<AdminApiError> {
  const failure = await request.catch((error: unknown) => error)
  if (!(failure instanceof AdminApiError)) throw new Error('expected an AdminApiError')
  return failure
}

describe('editorList', () => {
  test('asks for the list by its encoded slug and hands the abort signal on', async () => {
    stubbed = stubFetch({ '/api/deck/': () => Response.json({ success: true, deck: 'body' }) })
    const controller = new AbortController()

    const body: DeckBody = await editorList('deck', 'a b#c', controller.signal)

    expect(body.deck).toBe('body')
    expect(stubbed.sent.map((request) => request.url)).toEqual(['/api/deck/a%20b%23c'])
    expect(stubbed.sent[0]?.init?.signal).toBe(controller.signal)
  })

  test('words a failure the server did not word as the editor load failure', async () => {
    stubbed = stubFetch({ '/api/wanted/': () => new Response('{}', { status: 500 }) })

    const failure = await failureOf(editorList('wanted', 'w'))

    expect(failure.syncMessage).toMatchObject({
      messageKey: 'ui.editor.loadFailed',
      messageParams: { listType: 'wanted' },
    })
  })

  test("keeps the server's own wording of a failure", async () => {
    stubbed = stubFetch({
      '/api/deck/': () =>
        Response.json(
          { success: false, message: 'Deck not found', messageKey: 'admin.decks.notFound' },
          { status: 404 },
        ),
    })

    const failure = await failureOf(editorList('deck', 'gone'))

    expect(failure.syncMessage).toMatchObject({ messageKey: 'admin.decks.notFound' })
  })

  test('fails a 200 answer whose body says it did not succeed, rather than loading it', async () => {
    stubbed = stubFetch({ '/api/collection/': () => Response.json({ success: false }) })

    const failure = await failureOf(editorList('collection', 'c'))

    expect(failure.syncMessage).toMatchObject({
      messageKey: 'ui.editor.loadFailed',
      messageParams: { listType: 'collection' },
    })
  })
})
