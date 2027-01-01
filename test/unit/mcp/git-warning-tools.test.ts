import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { Client } from '@modelcontextprotocol/client'
import type { GitWarningFields } from '../../../src/admin/api/save-helpers'
import { getDefaultRitualConfig, resetRitualConfigCache } from '../../../src/config/ritual-config'
import { initGitRepo, refuseCommits, writeConfig } from '../../helpers/workspace'
import { toolData } from '../../mcp-test-utils'
import { setupMcpClient, type McpTestSession } from './harness'

/**
 * Wiring only: the tools that build their result field by field pass on the
 * route's `gitWarning`. When a route sends one is pinned on the handlers
 * (test/integration/git-warning-api.test.ts).
 */

type GitWarningCase = { tool: string; args: Record<string, unknown> }

const CASES: GitWarningCase[] = [
  {
    tool: 'add_card',
    args: { listType: 'deck', slug: 'test-deck', cardName: 'Counterspell' },
  },
  {
    tool: 'set_list_metadata',
    args: { listType: 'deck', slug: 'test-deck', description: 'Burn' },
  },
  { tool: 'update_config', args: { config: { searchDebounceMs: 250 } } },
]

describe('git warnings over MCP', () => {
  let session: McpTestSession
  let client: Client

  beforeEach(async () => {
    session = await setupMcpClient('git-warning-tools-test')
    client = session.client
    const { dir } = session.env
    const { admin } = getDefaultRitualConfig()
    await writeConfig(dir, { admin: { ...admin, gitEnabled: true, gitAutoCommit: true } })
    resetRitualConfigCache()
    initGitRepo(dir)
    await refuseCommits(dir)
  })

  afterEach(async () => {
    await session.close()
  })

  test.each(CASES)('$tool reports a commit that failed', async ({ tool, args }) => {
    const data = toolData<GitWarningFields>(await client.callTool({ name: tool, arguments: args }))
    expect(data.gitWarning?.messageKey).toBe('admin.api.git.commitFailed')
  })
})
