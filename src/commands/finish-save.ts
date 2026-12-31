/**
 * The root preAction hook's first step: finish a save an earlier run left
 * unfinished (`src/save/recover.ts`), asking about any file edited since.
 */

import type { Command } from 'commander'
import { isCommandOrSubcommand, qualifiedCommandName } from '../cli/command-name'
import type { DryRunOptions } from '../cli/options'
import {
  canPromptWithOutput,
  normalizeScriptingOptions,
  type ScriptingOptions,
} from '../cli/output'
import { ask } from '../cli/prompts'
import { t } from '../i18n/t'
import { hasUnfinishedSave, recoverSave, type ConflictChoice } from '../save/recover'
import { syncMessage, SyncMessageError } from '../sync/message'
import { COMMAND, commandLine } from '../util/cli-tokens'

/**
 * Commands that run with a save left unfinished: they read no list, or (`config`,
 * `doctor`, `self-update`) must work in a workspace that cannot be finished.
 */
const IGNORES_UNFINISHED_SAVE = ['help', 'config', 'doctor', 'self-update', 'license'] as const

/** Commands that write nothing by contract, or must see the files as they are. */
const WRITES_NOTHING = ['detect-changes'] as const

async function askWhichToKeep(file: string): Promise<ConflictChoice | undefined> {
  return ask<ConflictChoice>({
    type: 'select',
    message: t('cli.save.conflictPrompt', { file }),
    subject: 'cli.prompt.subject.saveConflict',
    choices: [
      { title: t('cli.save.conflictKeepEdited'), value: 'edited' },
      { title: t('cli.save.conflictKeepSaved'), value: 'saved' },
    ],
  })
}

/** The action command's options the hook reads. */
type FinishSaveOptions = DryRunOptions & Partial<ScriptingOptions> & { check?: boolean }

/** Whether the unfinished save is only one another process is in the middle of. */
async function finishesByItself(): Promise<boolean> {
  for (let waited = 0; waited < 2000; waited += 100) {
    await Bun.sleep(100)
    if (!(await hasUnfinishedSave())) return true
  }
  return false
}

/**
 * Finish the workspace's interrupted save, or fail the command: until it is
 * finished the lists hold part of it, so nothing may work from them.
 */
export async function finishInterruptedSave(actionCommand: Command): Promise<void> {
  const command = qualifiedCommandName(actionCommand)
  if (isCommandOrSubcommand(command, IGNORES_UNFINISHED_SAVE)) return
  if (!(await hasUnfinishedSave())) return
  const options = actionCommand.opts<FinishSaveOptions>()
  const writesNothing =
    options.dryRun === true ||
    options.check === true ||
    isCommandOrSubcommand(command, WRITES_NOTHING)
  if (writesNothing) {
    if (await finishesByItself()) return
    throw new SyncMessageError(
      syncMessage('domain.list.save.unfinished', { command: commandLine(COMMAND.lists) }),
    )
  }
  const mayAsk =
    canPromptWithOutput(normalizeScriptingOptions(options)) && process.stdout.isTTY === true
  await recoverSave(mayAsk ? askWhichToKeep : undefined)
}
