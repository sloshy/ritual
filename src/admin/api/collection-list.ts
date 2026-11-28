import fs from 'node:fs/promises'
import path from 'node:path'
import { getCollectionsDir } from '../../config/ritual-config'
import { parseTitleFromContent } from '../../list/section-format'
import { isListMarkdownFile } from '../../list/list-file-name'

/** One row of `GET /api/collections`. */
export type CollectionListItem = { slug: string; name: string }

/** `GET /api/collections` body. */
export interface CollectionsListResponse {
  collections: CollectionListItem[]
}

export async function handleListCollections(): Promise<Response> {
  const collectionsDir = getCollectionsDir()
  try {
    const files = await fs.readdir(collectionsDir)
    const collectionFiles = files.filter(isListMarkdownFile)
    const collections = await Promise.all(
      collectionFiles.map(async (f) => {
        const slug = f.replace(/\.md$/, '')
        try {
          const content = await fs.readFile(path.join(collectionsDir, f), 'utf-8')
          const name = parseTitleFromContent(content) ?? slug
          return { slug, name }
        } catch {
          return { slug, name: slug }
        }
      }),
    )
    const body: CollectionsListResponse = { collections }
    return Response.json(body)
  } catch {
    const body: CollectionsListResponse = { collections: [] }
    return Response.json(body)
  }
}
