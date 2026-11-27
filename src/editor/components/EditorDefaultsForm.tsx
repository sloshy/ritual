import { type Component, createMemo, createSignal, For, Show } from 'solid-js'
import {
  type Condition,
  FINISH_NAMES,
  VALID_FINISHES,
  VALID_CONDITIONS,
} from '../../card/finish-condition'
import { useT, useTKey } from '../../ui/i18n'
import {
  type EditorDefaults,
  type UseEditorDefaultsResult,
  parseSetCodesInput,
  formatSetCodesForDisplay,
} from '../useEditorDefaults'

type EditorDefaultsFormProps = {
  defaults: UseEditorDefaultsResult
  /** Whether the condition default is offered for this list type. */
  showCondition: boolean
}

/** Read the current condition default, narrowing through the discriminated union. */
function readCondition(d: EditorDefaults): Condition | undefined {
  return d.kind === 'wanted' ? undefined : d.condition
}

/**
 * The add-card defaults form (set codes, finish, condition). Rendered inside the
 * editor action bar's expandable defaults panel; the expand/collapse toggle and
 * active-state indicator live on the action bar itself.
 */
export const EditorDefaultsForm: Component<EditorDefaultsFormProps> = (props) => {
  const t = useT()
  const tKey = useTKey()
  // `setsInput` is a draft input value that commits to the canonical state on
  // blur/Enter, and follows the committed sets whenever they change. The memo in
  // front is what keeps a change to another default (the finish, the language)
  // from resetting a draft typed but not yet committed: its equality gate stops
  // an unchanged formatted value from re-seeding the draft. The action bar
  // mounts/unmounts this form via a <Show>, so an uncommitted draft is discarded
  // when the panel is closed.
  const committedSets = createMemo(() => formatSetCodesForDisplay(props.defaults.defaults().sets))
  const [setsInput, setSetsInput] = createSignal(() => committedSets())

  // `props.defaults.defaults` is already a memoized accessor; wrap it in a plain
  // function so reads stay reactive without adding a redundant memo node.
  const d = () => props.defaults.defaults()

  const commitSets = () => {
    const codes = parseSetCodesInput(setsInput())
    props.defaults.setSets(codes)
    setSetsInput(formatSetCodesForDisplay(codes))
  }

  const handleClear = () => {
    props.defaults.clear()
    setSetsInput('')
  }

  return (
    <div class="editor-defaults-body">
      <div class="editor-defaults-row">
        <label class="editor-defaults-label" for="defaults-sets">
          {t('ui.editor.defaultsSets')}
        </label>
        <input
          id="defaults-sets"
          type="text"
          class="form-input editor-defaults-sets-input"
          placeholder={t('ui.editor.defaultsSetsPlaceholder')}
          value={setsInput()}
          onInput={(e) => setSetsInput(e.currentTarget.value)}
          onBlur={commitSets}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commitSets()
            }
          }}
        />
        <p class="form-hint editor-defaults-hint">{t('ui.editor.defaultsSetsHint')}</p>
      </div>

      <div class="editor-defaults-row">
        <span class="editor-defaults-label">{t('ui.field.finish')}</span>
        <div class="editor-defaults-options">
          <label
            class={[
              'editor-defaults-option',
              { 'editor-defaults-option--selected': d().finish === undefined },
            ]}
          >
            <input
              type="radio"
              name="defaults-finish"
              checked={d().finish === undefined}
              onChange={() => props.defaults.setFinish(undefined)}
            />
            {t('ui.editor.defaultsAskEachTime')}
          </label>
          <For each={VALID_FINISHES}>
            {(finish) => (
              <label
                class={[
                  'editor-defaults-option',
                  { 'editor-defaults-option--selected': d().finish === finish },
                ]}
              >
                <input
                  type="radio"
                  name="defaults-finish"
                  checked={d().finish === finish}
                  onChange={() => props.defaults.setFinish(finish)}
                />
                {tKey(FINISH_NAMES[finish])}
              </label>
            )}
          </For>
        </div>
      </div>

      <Show when={props.showCondition}>
        <div class="editor-defaults-row">
          <span class="editor-defaults-label">{t('ui.field.condition')}</span>
          <div class="editor-defaults-options">
            <label
              class={[
                'editor-defaults-option',
                { 'editor-defaults-option--selected': readCondition(d()) === undefined },
              ]}
            >
              <input
                type="radio"
                name="defaults-condition"
                checked={readCondition(d()) === undefined}
                onChange={() => props.defaults.setCondition(undefined)}
              />
              {t('ui.editor.defaultsAskEachTime')}
            </label>
            <For each={VALID_CONDITIONS}>
              {(condition: Condition) => (
                <label
                  class={[
                    'editor-defaults-option',
                    { 'editor-defaults-option--selected': readCondition(d()) === condition },
                  ]}
                >
                  <input
                    type="radio"
                    name="defaults-condition"
                    checked={readCondition(d()) === condition}
                    onChange={() => props.defaults.setCondition(condition)}
                  />
                  {condition}
                </label>
              )}
            </For>
          </div>
        </div>
      </Show>

      <div class="editor-defaults-actions">
        <button
          type="button"
          class="btn btn-secondary btn-sm"
          onClick={handleClear}
          disabled={!props.defaults.hasActive()}
        >
          {t('ui.editor.defaultsClear')}
        </button>
      </div>
    </div>
  )
}
