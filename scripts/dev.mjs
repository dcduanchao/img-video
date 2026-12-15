import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const isWin = process.platform === 'win32'
const bin = (name) => path.join(root, 'node_modules', '.bin', name + (isWin ? '.cmd' : ''))

const server = spawn(process.execPath, ['server.mjs'], { cwd: root, stdio: 'inherit' })
const vite = spawn(bin('vite'), ['--host', '127.0.0.1', '--port', '5188'], { cwd: root, stdio: 'inherit', shell: isWin })

const shutdown = () => {
  server.kill()
  vite.kill()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
server.on('exit', (code) => { if (code) { vite.kill(); process.exit(code) } })
vite.on('exit', (code) => { if (code) { server.kill(); process.exit(code) } })
