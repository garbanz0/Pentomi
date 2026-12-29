import { parse } from '@babel/parser'
import {
  getBindingIdentifiers, isReferenced, traverse, type CallExpression, type Expression, type FunctionDeclaration, type Identifier,
  type JSXAttribute, type Node, type Statement, type StringLiteral,
} from '@babel/types'
import MagicString from 'magic-string'

/** Accept canonical project paths that can be used verbatim in JSX attributes. */
export function supportedFile(file: string) {
  const invalidSegment = file.split('/').some(part => !part || part === '..' || part === '.')
  return file.endsWith('.tsx') && !invalidSegment && !/[\\:"<>&?#\x00-\x1f]/.test(file)
}

// Keep the key grammar in sync with crates/engine/src/source.rs. It describes
// the test, so editing either style leaves both timeline identities intact.
const identifier = /^[A-Za-z_$][\w$]*$/
function operand(node: Expression) {
  if (node.type === 'Identifier' && identifier.test(node.name)) return node.name
  if (node.type === 'MemberExpression' && !node.computed &&
      node.object.type === 'Identifier' && identifier.test(node.object.name) &&
      node.property.type === 'Identifier' && identifier.test(node.property.name)) {
    return `${node.object.name}.${node.property.name}`
  }
}

// Branch history stores raw JS strings. Skip escape sequences so the stored
// bytes always equal the string React renders.
function plainString(node: Node): node is StringLiteral {
  return node.type === 'StringLiteral' && typeof node.extra?.raw === 'string' && !node.extra.raw.includes('\\')
}

function condition(node: Expression) {
  if (node.type !== 'BinaryExpression') return operand(node)
  if ((node.operator !== '===' && node.operator !== '!==') || node.left.type === 'PrivateName' ||
      !plainString(node.right) || !/^[\w-]+$/.test(node.right.value)) return
  const left = operand(node.left)
  if (left) return left + (node.operator === '===' ? '=' : '!=') + node.right.value
}

function localStyle(body: Statement[], ref: Identifier) {
  if (!identifier.test(ref.name)) return
  for (const item of body) {
    if (item.type !== 'VariableDeclaration' || item.kind !== 'const' || item.declarations.length !== 1) continue
    const { id, init } = item.declarations[0]
    if (id.type !== 'Identifier' || id.name !== ref.name) continue
    // A second reference might change behaviour outside the selected root.
    let reused = false
    for (const statement of body) {
      traverse(statement, (node, parents) => {
        if (node.type !== 'Identifier' && node.type !== 'JSXIdentifier') return
        if (node.name !== ref.name || node === id || node === ref) return
        // The property in props.className does not use a local named className.
        const parent = parents.at(-1)!.node
        if (parent.type === 'AssignmentExpression' || isReferenced(node, parent, parents.at(-2)?.node)) reused = true
      })
    }
    if (!reused) return init
  }
}

// Resolve imported bindings, not function names. An alias such as cn is safe
// here only when it imports one of these two string-joining functions directly.
function classImports(statements: Statement[]) {
  const imports = new Map<string, string>()
  for (const statement of statements) {
    if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') continue
    const source = statement.source.value
    if (source !== 'clsx' && source !== 'classnames') continue
    for (const spec of statement.specifiers) {
      if (spec.type === 'ImportSpecifier' && spec.importKind !== 'type') {
        const name = spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value
        if (name !== 'default' && !(source === 'clsx' && name === 'clsx')) continue
      } else if (spec.type !== 'ImportDefaultSpecifier') continue
      imports.set(spec.local.name, source)
    }
  }
  return imports
}

function helperStyle(call: CallExpression, body: Statement[], fn: Node, imports: Map<string, string>) {
  if (call.optional || call.typeParameters || call.typeArguments || call.callee.type !== 'Identifier') return
  const binding = call.callee.name
  const source = imports.get(binding)
  if (!source || Object.hasOwn(getBindingIdentifiers(fn), binding) ||
      body.some(stmt => Object.hasOwn(getBindingIdentifiers(stmt), binding))) return
  // One conditional argument, with ordinary string literals on either side.
  const index = call.arguments.findIndex(arg => !plainString(arg))
  const argument = call.arguments[index]
  if (!argument) return
  const choice = argument.type === 'Identifier' ? localStyle(body, argument) : argument
  if (choice?.type !== 'ConditionalExpression') return
  const before = call.arguments.slice(0, index)
  const after = call.arguments.slice(index + 1)
  if (!before.every(plainString) || !after.every(plainString)) return
  return { source, binding, call, argument, choice, before, after }
}

function branchStyle(name: string, attr: JSXAttribute, body: Statement[], fn: Node, imports: Map<string, string>) {
  if (attr.value?.type !== 'JSXExpressionContainer') return
  const expr = attr.value.expression
  const local = expr.type === 'Identifier' ? expr : undefined
  const value = local ? localStyle(body, local) : expr
  const helper = value?.type === 'CallExpression' ? helperStyle(value, body, fn, imports) : undefined
  const choice = helper?.choice ?? value
  if (choice?.type !== 'ConditionalExpression') return
  const key = condition(choice.test)
  const { consequent, alternate } = choice
  if (!key || !plainString(consequent) || !plainString(alternate) || consequent.value === alternate.value) return
  const suffix = helper ? `#${helper.source}.${helper.before.length}` : ''
  const keys = [1, 0].map(bit => `${name}#${key}#${bit}${suffix}`)
  return { keys, consequent, alternate, local, attr, helper }
}

interface Root {
  name: string
  tagEnd: number
  branch?: ReturnType<typeof branchStyle>
}

// Diagnostic text is fixed at transform time. Never copy values, prop names
// or the source expression into the page, or evaluate it a second time.
function classReason(attr: JSXAttribute, params: FunctionDeclaration['params']) {
  if (attr.value?.type !== 'JSXExpressionContainer') return 'Missing className value. Use a quoted class string.'
  const value = attr.value.expression
  if (value.type === 'TemplateLiteral' && value.expressions.length) {
    return 'This template builds classes at runtime. Use a literal className or one simple conditional.'
  }
  if (value.type === 'StringLiteral' || value.type === 'TemplateLiteral') {
    return 'This string is inside braces. Use a quoted className directly on the root.'
  }
  if (value.type === 'CallExpression' || value.type === 'OptionalCallExpression') {
    return 'This helper call is unsupported. Use a direct clsx or classnames import with one conditional and literal strings.'
  }
  if (value.type === 'ConditionalExpression') {
    if (value.consequent.type === 'ConditionalExpression' || value.alternate.type === 'ConditionalExpression') {
      return 'Nested class choices are unsupported. Use one condition with two literal class strings.'
    }
    return 'This class choice is unsupported. Use a flag or a simple equality test with two distinct literal strings.'
  }
  const ref = value.type === 'MemberExpression' || value.type === 'OptionalMemberExpression' ? value.object : value
  if (ref.type === 'Identifier' && params.some(param => Object.hasOwn(getBindingIdentifiers(param), ref.name))) {
    return 'A prop supplies these classes. Define a literal className on the root.'
  }
  if (value.type === 'Identifier') {
    return 'This variable cannot be edited safely. Use an inline literal or one conditional in a single-use local const.'
  }
  return 'This className is computed. Use a literal or one simple conditional.'
}

type Skipped = (name: string, tagEnd: number, reason: string) => void

// Discovery and instrumentation must make the same eligibility decision.
function roots(code: string, file: string, skipped?: Skipped): Root[] {
  if (!supportedFile(file)) return []
  let program
  try {
    program = parse(code, { sourceType: 'module', plugins: ['jsx', 'typescript'] }).program
  } catch (error) {
    // Leave incomplete saves to the app's normal compiler diagnostics.
    if (error instanceof SyntaxError) return []
    throw error
  }
  const found: Root[] = []
  const imports = classImports(program.body)
  for (const statement of program.body) {
    const decl = statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration'
      ? statement.declaration
      : statement
    const binding = decl?.type === 'VariableDeclaration' && decl.kind === 'const' && decl.declarations.length === 1
      ? decl.declarations[0] : undefined
    const fn = decl?.type === 'FunctionDeclaration' ? decl : binding?.init
    if (!fn || (fn.type !== 'FunctionDeclaration' && fn.type !== 'ArrowFunctionExpression') || fn.async || fn.generator) continue
    const name = fn.type === 'FunctionDeclaration' ? fn.id?.name : binding?.id.type === 'Identifier' ? binding.id.name : null
    if (!name || !/^[A-Z][\w$]*$/.test(name)) continue

    // Accept a single direct return. Do not guess which branch or nested function owns a node.
    const body = fn.body.type === 'BlockStatement' ? fn.body.body : []
    const last = body.at(-1)
    const root = fn.body.type === 'JSXElement' ? fn.body : last?.type === 'ReturnStatement' ? last.argument : null
    if (root?.type !== 'JSXElement') continue
    const { name: tag, attributes } = root.openingElement
    if (tag.type !== 'JSXIdentifier' || !/^[a-z]/.test(tag.name) || tag.end == null) continue
    if (attributes.some(attr => attr.type === 'JSXAttribute' &&
      (attr.name.type !== 'JSXIdentifier' || attr.name.name.startsWith('data-pentomi-')))) continue
    const classes = attributes.filter(attr => attr.type === 'JSXAttribute' && attr.name.name === 'className')
    if (classes.length !== 1 || classes[0].type !== 'JSXAttribute') continue
    // Only explain a known DOM root with a style. Custom elements may have
    // their own attribute observers. Never forward diagnostics to components.
    const explain = tag.name.includes('-') ? undefined : skipped
    if (body.slice(0, -1).some(item => item.type !== 'VariableDeclaration' && item.type !== 'ExpressionStatement')) {
      explain?.(name, tag.end, 'The render path is ambiguous. Use one direct return for this component.')
      continue
    }
    if (attributes.some(attr => attr.type === 'JSXSpreadAttribute')) {
      explain?.(name, tag.end, 'Pentomi cannot verify spread props. Use explicit props on the root.')
      continue
    }
    const branch = branchStyle(name, classes[0], body, fn, imports)
    if (!branch && classes[0].value?.type !== 'StringLiteral') {
      explain?.(name, tag.end, classReason(classes[0], fn.params))
      continue
    }
    found.push({ name, tagEnd: tag.end, branch })
  }
  return found
}

export function discoverStyles(code: string, file: string): string[] {
  return roots(code, file).flatMap(({ name, branch }) => branch?.keys ?? [name])
}

// A helper's timeline owns only the conditional literal. Pass the helper and
// the chosen argument once, in source order. Keep static text separate so
// previews can reconstruct the class using the latest base styles.
function markHelper(source: MagicString, helper: NonNullable<ReturnType<typeof helperStyle>>, yes: string, keys: string[]) {
  const { call, argument, binding, before, after } = helper
  const literal = (node: StringLiteral) => JSON.stringify(node.value)
  const join = (nodes: StringLiteral[]) => JSON.stringify(nodes.map(s => s.value).filter(Boolean).join(' '))
  const args = [...before.map(literal), 'v', ...after.map(literal)].join(', ')
  source.overwrite(call.start!, argument.start!, `((f, v) => ({
    className: f(${args}),
    "data-pentomi-key": v === ${JSON.stringify(yes)} ? "${keys[0]}" : "${keys[1]}",
    "data-pentomi-before": ${join(before)},
    "data-pentomi-after": ${join(after)},
    "data-pentomi-literal": v
  }))(${binding}, `)
  source.overwrite(argument.end!, call.end!, ')')
}

/** Add development-only ownership to the supported root, leaving the TSX on disk alone. */
export function markComponents(
  code: string, file: string, names?: readonly string[], shared = false, options?: { explainSkipped: boolean },
) {
  if (names?.length === 0) return null
  const source = new MagicString(code)
  // Skips are informational only. They never receive the ownership markers
  // used by preview, capture or writes. Existing spread attributes stay last.
  const skipped: Skipped = (name, tagEnd, reason) => {
    if (names && !names.includes(name)) return
    source.appendLeft(tagEnd, ` data-pentomi-skip="${reason}" data-pentomi-name="${name}" data-pentomi-source="${file}"`)
  }
  for (const { name, tagEnd, branch } of roots(code, file, options?.explainSkipped ? skipped : undefined)) {
    if (names && !names.includes(name)) continue
    let markers = ` data-pentomi-component="${name}" data-pentomi-file="${file}"`
    if (shared) markers += ' data-pentomi-shared=""'
    if (branch) {
      const { keys, consequent, alternate, local, attr, helper } = branch
      if (helper) {
        markHelper(source, helper, consequent.value, keys)
        source.overwrite(attr.start!, attr.value!.start! + 1, '{...')
      } else if (local) {
        // Read the immutable result, never re-run a condition or a getter.
        markers += ` data-pentomi-key={${local.name} === ${JSON.stringify(consequent.value)} ? "${keys[0]}" : "${keys[1]}"}`
      } else {
        // Keep the original test in place. Each arm produces both JSX props.
        source.overwrite(attr.start!, attr.value!.start! + 1, '{...')
        for (const [str, key] of [[consequent, keys[0]], [alternate, keys[1]]] as const) {
          source.prependRight(str.start!, '{ className: ')
          source.appendLeft(str.end!, `, "data-pentomi-key": "${key}" }`)
        }
      }
    }
    source.appendLeft(tagEnd, markers)
  }

  if (!source.hasChanged()) return null
  return {
    code: source.toString(),
    map: source.generateMap({ source: file, includeContent: true, hires: true }),
  }
}
