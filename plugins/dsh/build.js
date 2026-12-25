import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

// 只在开发者打包时编译。已安装的插件不运行 Cargo，也不从 PATH 解析 sdd。
const root = fileURLToPath(new URL('../../', import.meta.url))
const targetDir = join(root, 'target')
const { values } = parseArgs({ options: { target: { type: 'string' } } })
const host = execFileSync('rustc', ['--print', 'host-tuple'], { cwd: root, encoding: 'utf8' }).trim()
const target = values.target ?? host
if (!/^[a-z0-9_]+(?:-[a-z0-9_]+){2,}$/.test(target)) throw new Error('请提供有效的 Rust 目标三元组。')
const build = spawnSync('cargo', [
  'build', '--release', '--locked', '--bin', 'sdd', '--target', target, '--target-dir', targetDir,
], { cwd: root, stdio: 'inherit' })
if (build.error) throw build.error
if (build.status !== 0) process.exit(build.status ?? 1)

const dir = fileURLToPath(new URL('./bin/', import.meta.url))
const name = target.split('-').includes('windows') ? 'sdd.exe' : 'sdd'
mkdirSync(dir, { recursive: true })
// 本机先检查可执行性和版本；交叉编译的程序不能在构建机上直接运行。
const stage = mkdtempSync(join(dir, '.build-'))
try {
  const staged = join(stage, name)
  copyFileSync(join(targetDir, target, 'release', name), staged)
  chmodSync(staged, 0o755)
  if (target === host) {
    const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
    const actual = execFileSync(staged, ['--version'], { encoding: 'utf8' }).trim()
    if (actual !== `sdd ${version}`) throw new Error(`程序版本 ${actual} 与插件版本 ${version} 不匹配。`)
  }
  renameSync(staged, join(dir, name))
} finally {
  rmSync(stage, { recursive: true, force: true })
}
