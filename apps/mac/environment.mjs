import { dirname } from 'node:path'

// Forward only the settings required by local workers, including when the
// manager runs directly from source. Trusted Vite projects can still read
// their own environment files and run code as the current Mac user.
export function workerEnvironment(history, source = process.env) {
  const env = {}
  for (const key of ['HOME', 'TMPDIR', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ']) {
    if (source[key] !== undefined) env[key] = source[key]
  }
  if (source.PENTOMI_DESKTOP === '1') {
    env.PENTOMI_DESKTOP = '1'
    env.PATH = dirname(process.execPath) + ':/usr/bin:/bin:/usr/sbin:/sbin'
  } else {
    // Source checkouts invoke the developer's Rust toolchain and locked cache.
    for (const key of ['PATH', 'CARGO_HOME', 'CARGO_NET_OFFLINE', 'RUSTUP_HOME', 'RUSTUP_TOOLCHAIN']) {
      if (source[key] !== undefined) env[key] = source[key]
    }
  }
  if (history) env.PENTOMI_DATA_DIR = history
  return env
}
