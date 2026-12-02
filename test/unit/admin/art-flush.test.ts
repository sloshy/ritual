import { afterEach, describe, expect, it } from 'bun:test'
import { createArtFlush } from '../../../src/admin/site/card-art'
import { apiMessage } from '../../../src/api/result'
import type { ArtFlushResult } from '../../../src/editor/editor-config'
import type { PendingArt } from '../../../src/editor/pending-art'
import { nestSync, syncMessage, type SyncText } from '../../../src/sync/message'
import { stubFetch, type StubbedFetch } from '../../helpers/stub-fetch'

const FIRST: PendingArt = { cardId: 4, stagedId: 4, art: { url: 'https://example.test/a.png' } }
const SECOND: PendingArt = { cardId: 9, stagedId: 9, art: null }

/** The flush's banner for `count` failed writes, the first of them on `cardId`, and why. */
function failedFlush(
  landed: readonly PendingArt[],
  count: number,
  cardId: number,
  reason: SyncText,
): ArtFlushResult {
  return {
    landed,
    failure: {
      kind: 'message',
      message: syncMessage('admin.art.pendingFailed', { count, cardId: String(cardId), reason }),
    },
  }
}

/** An art route answer for one write. */
type ArtAnswer = () => Response

/** One row: what the art route answers, and the flush of one write it comes to. */
type FlushRow = [label: string, answer: ArtAnswer, expected: ArtFlushResult]

const ROWS: FlushRow[] = [
  [
    'a request that never arrived is worded with its own text',
    () => {
      throw new Error('Network error')
    },
    failedFlush(
      [],
      1,
      4,
      nestSync(apiMessage('admin.art.requestFailed', { reason: 'Network error' })),
    ),
  ],
  [
    'an unworded 500 is worded with its status',
    () => Response.json({ success: false }, { status: 500 }),
    failedFlush([], 1, 4, nestSync(apiMessage('admin.art.saveFailed', { status: 500 }))),
  ],
  [
    'a 502 whose body is not JSON is worded with its status',
    () => new Response('<html>Bad gateway</html>', { status: 502 }),
    failedFlush([], 1, 4, nestSync(apiMessage('admin.art.saveFailed', { status: 502 }))),
  ],
  [
    "a worded refusal keeps the server's sentence",
    () =>
      Response.json({ success: false, message: 'Card 4 is not in this list.' }, { status: 400 }),
    failedFlush([], 1, 4, 'Card 4 is not in this list.'),
  ],
  [
    'a 200 without success: true is a failed write',
    () => Response.json({}),
    failedFlush([], 1, 4, nestSync(apiMessage('admin.art.saveFailed', { status: 200 }))),
  ],
  ['a landed write', () => Response.json({ success: true }), { landed: [FIRST], failure: null }],
]

describe('createArtFlush', () => {
  let stubbed: StubbedFetch | undefined
  afterEach(() => {
    stubbed?.restore()
    stubbed = undefined
  })

  it.each(ROWS)('%s', async (_label, answer, expected) => {
    stubbed = stubFetch({ '/api/art/': answer })

    expect(await createArtFlush('collection')('binder', [FIRST])).toEqual(expected)
    expect(stubbed.sent.map((request) => [request.method, request.url, request.body])).toEqual([
      ['PUT', '/api/art/collection/binder', { cardId: 4, art: FIRST.art }],
    ])
  })

  it('writes every write in turn: the landed ones listed, the first failure kept, every failure counted', async () => {
    const answers: ArtAnswer[] = [
      () => Response.json({ success: false, message: 'First refused.' }, { status: 400 }),
      () => Response.json({ success: true }),
      () => Response.json({ success: false, message: 'Third refused.' }, { status: 400 }),
    ]
    stubbed = stubFetch({ '/api/art/': () => answers.shift()!() })
    const third: PendingArt = { cardId: 12, stagedId: 12, art: null }

    const flushed = await createArtFlush('deck')('my deck', [FIRST, SECOND, third])

    expect(flushed).toEqual(failedFlush([SECOND], 2, 4, 'First refused.'))
    expect(stubbed.sent.map((request) => request.body)).toEqual([
      { cardId: 4, art: FIRST.art },
      { cardId: 9, art: null },
      { cardId: 12, art: null },
    ])
  })
})
