import { execFile } from 'node:child_process'
import { lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

// Keep the supervisor's PATH, credential helpers, GIT_DIR, config overrides
// and other inherited Git state out of the selected project's history.
const environment = {
  PATH: '/usr/bin:/bin', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1',
}
const options = [
  '--no-pager', '--no-lazy-fetch', '--no-replace-objects', '--no-optional-locks',
  '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
  '-c', 'log.showSignature=false', '-c', 'log.decorate=false',
]
const execute = promisify(execFile)
let executable
async function binary() {
  if (process.platform !== 'darwin') return '/usr/bin/git'
  // /usr/bin/git can prompt to install developer tools on first use. Only
  // run the selected toolchain's real executable, never a project binary.
  if (!executable) {
    const { stdout } = await execute('/usr/bin/xcode-select', ['--print-path'], {
      env: environment, cwd: '/', timeout: 1500, maxBuffer: 8192,
    })
    if (!isAbsolute(stdout)) throw Error('No developer tools.')
    executable = join(stdout.trimEnd(), 'usr/bin/git')
  }
  return executable
}

function enclosingFolder(root) {
  if (!isAbsolute(root) || realpathSync(root) !== root || !lstatSync(root).isDirectory()) {
    throw Error('Project moved.')
  }
  for (let dir = root; dir !== dirname(dir); dir = dirname(dir)) {
    if (dir !== root && dir === homedir()) break
    const marker = lstatSync(join(dir, '.git'), { throwIfNoEntry: false })
    if (!marker) continue
    // Linked worktrees use a regular .git file. Don't follow a symlink
    // or silently fall back to the outer repo if the nearest marker is bad.
    if (!marker.isDirectory() && !marker.isFile()) throw Error('Invalid Git folder.')
    return dir
  }
}

// Arguments are built by the supervisor. Neither the web view nor Vite
// supplies a command line. Raw stdout preserves NUL delimiters and blob sizes.
export async function git(root, args, { input, maxBuffer = 4 * 1024 * 1024, timeout = 5000, signal } = {}) {
  const repo = enclosingFolder(root)
  if (!repo || (!['rev-parse', 'log', 'ls-tree', 'diff-tree', 'cat-file'].includes(args[0]) &&
      args.join(' ') !== 'symbolic-ref --quiet HEAD')) throw Error('Expected a local Git read.')
  const bin = await binary()
  const command = execute(bin, [...options, ...args], {
    env: { ...environment, GIT_CEILING_DIRECTORIES: dirname(repo) },
    cwd: root, encoding: 'buffer', maxBuffer, timeout, signal, killSignal: 'SIGKILL',
  })
  // An aborted command can close the pipe before the batch has drained.
  command.child.stdin?.on('error', () => command.child.kill('SIGKILL'))
  command.child.stdin?.end(input)
  try {
    return (await command).stdout
  } catch (error) {
    // Git diagnostics can contain paths and other private project details.
    throw Object.assign(Error('Cannot read local Git history.'), { code: error.code })
  }
}

export async function detectRepository(root, { signal } = {}) {
  try {
    const repo = enclosingFolder(root)
    if (!repo) return { status: 'none' }
    const read = async args => (await git(root, args, { timeout: 2000, maxBuffer: 32 * 1024, signal })).toString('utf8')
    const optional = async args => {
      try { return (await read(args)).trimEnd() }
      catch (error) { if (error.code === 1) return null; throw error }
    }
    const prefix = root === repo ? '' : root.slice(repo.length + 1) + '/'
    const folder = await read(['rev-parse', '--is-inside-work-tree', '--show-toplevel', '--show-prefix', '--is-shallow-repository'])
    const expected = 'true\n' + repo + '\n' + prefix + '\n'
    if (folder !== expected + 'true\n' && folder !== expected + 'false\n') return { status: 'unavailable' }
    const shallow = folder === expected + 'true\n'
    const ref = await optional(['symbolic-ref', '--quiet', 'HEAD'])
    const branch = ref?.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null
    const head = await optional(['rev-parse', '--verify', '--quiet', '--end-of-options', 'HEAD^{commit}'])
    if (!head && branch && !await optional(['rev-parse', '--verify', '--quiet', 'HEAD'])) {
      return { status: 'empty', branch, prefix, shallow }
    }
    if (!head || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) return { status: 'unavailable' }
    return { status: 'ready', head, branch, shallow, prefix }
  } catch {
    return { status: 'unavailable' }
  }
}
