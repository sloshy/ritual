import { spyOn } from 'bun:test'
import fs from 'node:fs/promises'

type Mutation = 'open' | 'rename' | 'rm' | 'unlink' | 'writeFile' | 'mkdir'
const MUTATIONS: readonly Mutation[] = ['open', 'rename', 'rm', 'unlink', 'writeFile', 'mkdir']

/**
 * Make the file-system calls a save writes with throw where `fails` answers true,
 * counting from 0. Returns the count; `mock.restore()` puts the calls back.
 */
export function failCalls(fails: (call: number) => boolean): () => number {
  let calls = 0
  for (const name of MUTATIONS) {
    const real = fs[name] as (...args: unknown[]) => Promise<unknown>
    const stub = async (...args: unknown[]): Promise<unknown> => {
      if (fails(calls++)) throw new Error(`disk error in ${name}`)
      return real.apply(fs, args)
    }
    spyOn(fs, name).mockImplementation(stub as never)
  }
  return () => calls
}
