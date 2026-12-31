import { createList, isListLifecycleError } from '../../src/list/list-lifecycle'

/** Create an empty deck as `ritual new` does, and return its path. */
export async function newDeckFile(name: string, format: string): Promise<string> {
  const created = await createList('deck', name, format)
  if (isListLifecycleError(created)) throw new Error(created.message.message)
  return created.filePath
}
