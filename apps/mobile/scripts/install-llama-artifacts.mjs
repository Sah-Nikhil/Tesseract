// Ensures llama.rn's prebuilt native libraries are extracted after install.
//
// Two problems this works around:
//  1. bun blocks dependency postinstall scripts by default, so llama.rn's own
//     `download-native-artifacts.js` never runs on a fresh `bun install` and the
//     Android build fails with missing .so files.
//  2. On Windows, the GNU `tar` that ships with Git is first on PATH and misreads
//     drive-letter archive paths ("C:\...\Temp\..." -> tries to connect to host
//     "C:"), so extraction fails. Windows' own bsdtar (System32\tar.exe) handles
//     these paths correctly, so we prepend System32 to PATH on win32.
//
// Wired as the root `postinstall` script and safe to run repeatedly (llama.rn's
// downloader is idempotent — it skips artifacts whose checksum marker matches).
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

const script = path.resolve('node_modules/llama.rn/install/download-native-artifacts.js')

if (!existsSync(script)) {
  console.log('[install-llama-artifacts] llama.rn not installed; skipping.')
  process.exit(0)
}

const env = { ...process.env }
if (process.platform === 'win32') {
  const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  env.PATH = `${system32}${path.delimiter}${env.PATH ?? ''}`
}

const result = spawnSync(process.execPath, [script], { stdio: 'inherit', env })
process.exit(result.status ?? 0)
