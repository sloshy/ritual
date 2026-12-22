/**
 * Rules that read facts out of source files for a test to judge; they never
 * enforce anything. Each report's message is the fact, as JSON.
 */

/** @param {string} name */
function isCommandLineCall(name) {
  return /^(?:bare)?[cC]ommandLine$/.test(name)
}

export default {
  meta: { name: 'probe' },
  rules: {
    /** Every `commandLine(COMMAND.x, FLAG.y …)` / `bareCommandLine(…)` call. */
    'command-lines': {
      meta: { schema: [] },
      create(context) {
        const text = (node) => context.sourceCode.getText(node)
        return {
          CallExpression(node) {
            if (node.callee.type !== 'Identifier' || !isCommandLineCall(node.callee.name)) return
            const [first, ...rest] = node.arguments
            if (first === undefined) return
            const command = /^COMMAND\.(\w+)$/.exec(text(first))?.[1]
            if (command === undefined) return
            const flags = rest.flatMap((argument) =>
              [...text(argument).matchAll(/\bFLAG\.(\w+)/g)].map((match) => match[1]),
            )
            context.report({ node, message: JSON.stringify({ command, flags }) })
          },
        }
      },
    },

    /** Every comment that mentions `eslint` or `oxlint`: a disable directive, a config, or prose. */
    'lint-comments': {
      meta: { schema: [] },
      create(context) {
        return {
          Program() {
            for (const comment of context.sourceCode.getAllComments()) {
              if (!/eslint|oxlint/.test(comment.value)) continue
              context.report({ loc: comment.loc, message: JSON.stringify(comment.value) })
            }
          },
        }
      },
    },
  },
}
