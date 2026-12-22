/**
 * The project's own lint rules, which enforce AGENTS.md. `[lint] plugins` in
 * `bunfig.toml` loads this module, and `[lint.rules]` turns each rule on.
 *
 * `defaultOptions` carries what TOML cannot: the repository root (a rule only
 * sees the directory lint was started in) and the commented layer table.
 */

import path from 'node:path'
import { ALLOWED_UPWARD_IMPORTS, LAYERS } from './layers.js'
import noAnonymousObjectTypes from './no-anonymous-object-types.js'
import noBareIntlLocale from './no-bare-intl-locale.js'
import noInlinePlural from './no-inline-plural.js'
import noUntranslatedLiteral from './no-untranslated-literal.js'
import noUpwardImport from './no-upward-import.js'

const root = path.resolve(import.meta.dirname, '..')

/** `rule` with the options this repository runs it with. */
function withDefaults(rule, options) {
  return { ...rule, meta: { ...rule.meta, defaultOptions: [options] } }
}

export default {
  meta: { name: 'ritual' },
  rules: {
    'no-anonymous-object-types': noAnonymousObjectTypes,
    'no-bare-intl-locale': noBareIntlLocale,
    'no-inline-plural': noInlinePlural,
    'no-untranslated-literal': withDefaults(noUntranslatedLiteral, { root }),
    'no-upward-import': withDefaults(noUpwardImport, {
      root,
      layers: LAYERS,
      allow: ALLOWED_UPWARD_IMPORTS,
    }),
  },
}
