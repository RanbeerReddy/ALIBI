import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'

const root = import.meta.dirname
const local = join(root, '.blood', 'bin', process.platform === 'win32' ? 'blood.exe' : 'blood')
const tool = process.env.BLOOD_BIN || (existsSync(local) ? local : 'blood')
const llvm = 'C:/Program Files/LLVM/bin'
if (process.platform === 'win32' && existsSync(llvm)) {
  process.env.BLOOD_CC ||= join(llvm, 'clang.exe')
  process.env.BLOOD_WASM_LD ||= join(llvm, 'wasm-ld.exe')
}

function blood(...args) {
  const task = spawnSync(tool, args, { cwd: join(root, 'engine'), stdio: 'inherit' })
  if (task.error) throw task.error
  if (task.status !== 0) process.exit(task.status || 1)
}

blood('check', '--offline')
blood('test', '--offline', '--engine', 'vm')
blood('lint')
blood('build', 'alibi', '--target', 'wasm32-unknown-unknown', '--emit', 'cdylib',
  '--opt', 'z', '--offline', '-o', resolve(root, 'web/alibi.wasm'))
