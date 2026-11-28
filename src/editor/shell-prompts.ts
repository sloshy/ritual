/**
 * The prompt-host keys the editor shell renders a dialog for (`EditorShell`
 * mounts `TagsEditDialog` and `CategoriesEditDialog`). Every app that mounts an
 * editor offers them; a leaf beside the two prompt modules, so a providers file
 * can list them without importing the shell.
 */

import type { AnyPromptKey } from '../ui/prompt-host'
import { CATEGORIES_PROMPT } from './categories-prompt'
import { TAGS_PROMPT } from './tags-prompt'

export const EDITOR_SHELL_PROMPTS: readonly AnyPromptKey[] = [TAGS_PROMPT, CATEGORIES_PROMPT]
