import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import { createFilePick } from '../../../src/admin/site/file-pick'

/** A fake file whose `text()` the test settles by hand. */
type HeldFile = {
  file: File
  resolve: (text: string) => void
  reject: (error: unknown) => void
}

function heldFile(name: string): HeldFile {
  const read = Promise.withResolvers<string>()
  const file = { name, text: () => read.promise } as unknown as File
  return { file, resolve: read.resolve, reject: read.reject }
}

/** A fake file input holding `file` (none when omitted) and a value to clear. */
function fakeInput(file?: File): HTMLInputElement {
  return {
    files: file === undefined ? [] : [file],
    value: 'C:\\fakepath\\picked',
  } as unknown as HTMLInputElement
}

/** Lets the read's continuation run. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** What `onRead` was called with: the text and the file's name. */
type ReadCall = [string, string]

describe('createFilePick', () => {
  let logged: Mock<typeof console.error>

  beforeEach(() => {
    logged = spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    logged.mockRestore()
  })

  function recordingPick(): { calls: ReadCall[]; pick: ReturnType<typeof createFilePick> } {
    const calls: ReadCall[] = []
    const pick = createFilePick((text, file) => calls.push([text, file.name]))
    return { calls, pick }
  }

  test('reads the picked file, clears the input, and is reading until the read lands', async () => {
    const { calls, pick } = recordingPick()
    const first = heldFile('a.csv')
    const input = fakeInput(first.file)
    pick.pick(input)
    expect(input.value).toBe('')
    expect(pick.reading()).toBe(true)

    first.resolve('one')
    await settle()
    expect(calls).toEqual([['one', 'a.csv']])
    expect(pick.reading()).toBe(false)
  })

  test('a later pick wins when the earlier read lands last', async () => {
    const { calls, pick } = recordingPick()
    const first = heldFile('a.csv')
    const second = heldFile('b.csv')
    pick.pick(fakeInput(first.file))
    pick.pick(fakeInput(second.file))

    second.resolve('two')
    await settle()
    expect(pick.reading()).toBe(false)
    first.resolve('one')
    await settle()
    expect(calls).toEqual([['two', 'b.csv']])
    expect(pick.reading()).toBe(false)
  })

  test('reading stays up until the latest pick settles, whatever the replaced one does', async () => {
    const { calls, pick } = recordingPick()
    const first = heldFile('a.csv')
    const second = heldFile('b.csv')
    pick.pick(fakeInput(first.file))
    pick.pick(fakeInput(second.file))

    first.resolve('one')
    await settle()
    expect(pick.reading()).toBe(true)
    expect(calls).toEqual([])

    second.resolve('two')
    await settle()
    expect(pick.reading()).toBe(false)
    expect(calls).toEqual([['two', 'b.csv']])
  })

  test('a rejected read of a replaced pick does nothing', async () => {
    const { calls, pick } = recordingPick()
    const first = heldFile('a.csv')
    const second = heldFile('b.csv')
    pick.pick(fakeInput(first.file))
    pick.pick(fakeInput(second.file))

    first.reject(new Error('gone'))
    await settle()
    expect(logged).not.toHaveBeenCalled()
    expect(pick.reading()).toBe(true)
    expect(calls).toEqual([])
  })

  test('a rejected read of the latest pick is logged, calls nothing and stops reading', async () => {
    const { calls, pick } = recordingPick()
    const first = heldFile('a.csv')
    pick.pick(fakeInput(first.file))
    const error = new Error('unreadable')

    first.reject(error)
    await settle()
    expect(logged).toHaveBeenCalledWith(error)
    expect(calls).toEqual([])
    expect(pick.reading()).toBe(false)
  })

  test('an input with no file changes nothing', () => {
    const { calls, pick } = recordingPick()
    const input = fakeInput()
    pick.pick(input)
    expect(input.value).toBe('C:\\fakepath\\picked')
    expect(pick.reading()).toBe(false)
    expect(calls).toEqual([])
  })
})
