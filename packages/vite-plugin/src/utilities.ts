import { existsSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parseExpression } from '@babel/parser'
import { compile } from '@tailwindcss/node'

// SQLite keeps the literal's original spelling. Preview the value React renders.
export function jsxClass(raw: string) {
  if (!/[&\r]/.test(raw)) return raw
  const quote = raw.includes('"') ? "'" : '"'
  const element = parseExpression(`<i className=${quote}${raw}${quote} />`, { plugins: ['jsx'] })
  if (element.type === 'JSXElement') {
    const attr = element.openingElement.attributes[0]
    if (attr?.type === 'JSXAttribute' && attr.value?.type === 'StringLiteral') return attr.value.value
  }
  throw new Error('Expected a literal class name')
}

export function themeEntry(root: string, stylesheet?: string) {
  stylesheet ??= existsSync(join(root, 'src/styles.css')) ? 'src/styles.css' : 'src/index.css'
  const file = stylesheet.replace(/^\.\//, '')
  if (!file.endsWith('.css') || /[\\:"<>?#\x00-\x1f]/.test(file) ||
      file.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Use a project-relative .css path for the Pentomi stylesheet.')
  }
  const entry = join(realpathSync(root), file)
  if (!statSync(entry, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Cannot find ${file}. Set the Pentomi stylesheet to the app’s Tailwind entry.`)
  }
  if (realpathSync(entry) !== entry) throw new Error(`Use a stylesheet without symlinks. Check ${file}.`)
  return entry
}

export async function previewCss(root: string, classes: string[], stylesheet?: string) {
  if (classes.length < 2) return ''
  const entry = themeEntry(root, stylesheet)
  // Reference the app theme without emitting its global styles. Bare
  // utility selectors match descendants of a scope, so start at the parent
  // and stop at every unmarked element (including siblings and nested icons).
  const compiler = await compile(`
    @reference "pentomi:theme";
    @layer utilities {
      @scope (:has(> [data-pentomi-preview])) to (:not([data-pentomi-preview])) {
        @tailwind utilities;
      }
    }
  `, {
    base: root,
    onDependency() {},
    // Keep the configured path out of the CSS. Resolve the theme's own
    // imports relative to its file using Tailwind's default resolver.
    async customCssResolver(id) {
      if (id === 'pentomi:theme') return entry
    },
  })
  const candidates = new Set(classes.flatMap(value => value.split(/\s+/)).filter(Boolean))
  return compiler.build([...candidates])
}
