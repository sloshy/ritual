import { displayWidth, padEndDisplay, padStartDisplay } from '../i18n/width'

/** A plain-text table: its heading row, then its body rows. */
export type TextTable = readonly [heading: readonly string[], ...rows: (readonly string[])[]]

/**
 * Pad a table into lines, in terminal columns rather than code units (a list
 * name, a card name, or a translated heading need not be ASCII). The columns in
 * `rightAligned` (the counts) pad on the left, wherever they sit; any other
 * last column is left unpadded, so no line carries trailing spaces. The shared
 * layout of the CLI's plain-text tables (`lists`, `where`).
 */
export function padTable(table: TextTable, rightAligned: ReadonlySet<number>): string[] {
  // A loop rather than `Math.max(...spread)`: a table can run to tens of
  // thousands of rows, past what a spread argument list holds.
  const widths = table[0].map(() => 0)
  for (const cells of table) {
    for (let column = 0; column < widths.length; column++) {
      widths[column] = Math.max(widths[column] ?? 0, displayWidth(cells[column] ?? ''))
    }
  }
  return table.map((cells) =>
    cells
      .map((cell, column) => {
        const width = widths[column] ?? 0
        if (rightAligned.has(column)) return padStartDisplay(cell, width)
        return column === cells.length - 1 ? cell : padEndDisplay(cell, width)
      })
      .join('  '),
  )
}
