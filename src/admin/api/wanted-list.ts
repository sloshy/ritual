import fs from 'node:fs/promises'
import path from 'node:path'
import { getWantedDir } from '../../config/ritual-config'
import { parseTitleFromContent } from '../../list/section-format'
import { isListMarkdownFile } from '../../list/list-file-name'

/** One row of `GET /api/wanted`. */
export type WantedListItem = { slug: string; name: string }

/** `GET /api/wanted` body. */
export interface WantedListsListResponse {
  wantedLists: WantedListItem[]
}

export async function handleListWantedLists(): Promise<Response> {
  const wantedListsDir = getWantedDir()
  try {
    const files = await fs.readdir(wantedListsDir)
    const wantedListFiles = files.filter(isListMarkdownFile)
    const wantedLists = await Promise.all(
      wantedListFiles.map(async (f) => {
        const slug = f.replace(/\.md$/, '')
        try {
          const content = await fs.readFile(path.join(wantedListsDir, f), 'utf-8')
          const name = parseTitleFromContent(content) ?? slug
          return { slug, name }
        } catch {
          return { slug, name: slug }
        }
      }),
    )
    const body: WantedListsListResponse = { wantedLists }
    return Response.json(body)
  } catch {
    const body: WantedListsListResponse = { wantedLists: [] }
    return Response.json(body)
  }
}
