import { createSignal, type Accessor } from 'solid-js'

/** A file input whose picked file is read as text. */
export type FilePick = {
  /** True from a pick until the read of the latest pick settles. */
  reading: Accessor<boolean>
  /** The input's `change` handler. */
  pick: (input: HTMLInputElement) => void
}

/**
 * `onRead` gets the text of the latest picked file, and the file. A pick made
 * while an earlier read is out replaces it: the earlier text is dropped when it
 * arrives.
 */
export function createFilePick(onRead: (text: string, file: File) => void): FilePick {
  const [reading, setReading] = createSignal(false)
  // The pick whose read counts; an earlier one's answer is ignored.
  let latest: File | null = null
  const pick = (input: HTMLInputElement): void => {
    const file = input.files?.[0]
    if (!file) return
    latest = file
    // The `File` stays readable. Without this a browser fires no `change`
    // when the same file is chosen again, so it would not be read again.
    input.value = ''
    setReading(true)
    file.text().then(
      (text) => {
        if (latest !== file) return
        onRead(text, file)
        setReading(false)
      },
      (error: unknown) => {
        if (latest !== file) return
        console.error(error)
        setReading(false)
      },
    )
  }
  return { reading, pick }
}
