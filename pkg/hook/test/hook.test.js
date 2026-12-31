import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { hookInstall, hookPreCommit } from '../index.js'
import { styleTransform } from '../styleFix.js'

const tmpMake = () => mkdtempSync(join(tmpdir(), 'anydb-hook-')),
  BIN_PATH = resolve(import.meta.dirname, '../bin/anydb-hook.js')

test('hookInstall configures git core.hooksPath and executable pre-commit hook', async () => {
  const git_dir = tmpMake(),
    plain_dir = tmpMake()
  try {
    expect(await hookInstall(plain_dir)).toBe(0)
    expect(existsSync(join(plain_dir, '.githooks/pre-commit'))).toBe(false)
    spawnSync('git', ['init', '-b', 'main'], { cwd: git_dir })
    expect(await hookInstall(git_dir)).toBe(0)
    const hooks_path = spawnSync('git', ['config', 'core.hooksPath'], {
      cwd: git_dir,
      encoding: 'utf8'
    })
    expect(hooks_path.stdout.trim()).toBe('.githooks')
    expect(statSync(join(git_dir, '.githooks/pre-commit')).mode & 0o111).toBeGreaterThan(0)
  } finally {
    rmSync(git_dir, { recursive: true, force: true })
    rmSync(plain_dir, { recursive: true, force: true })
  }
})

test('anydb-hook CLI installs hook and rejects unknown actions', () => {
  const git_dir = tmpMake()
  try {
    spawnSync('git', ['init', '-b', 'main'], { cwd: git_dir })
    const ok = spawnSync('node', [BIN_PATH, 'install', '--dir', git_dir], {
        encoding: 'utf8'
      }),
      bad = spawnSync('node', [BIN_PATH, 'unknown'], { encoding: 'utf8' })
    expect(ok.status).toBe(0)
    expect(existsSync(join(git_dir, '.githooks/pre-commit'))).toBe(true)
    expect(bad.status).toBe(1)
  } finally {
    rmSync(git_dir, { recursive: true, force: true })
  }
})

test('styleTransform merges consecutive const/export const and preserves comments', () => {
  const src =
      'const a = 1\n' +
      '// keep comment\n' +
      'const b = 2;\n' +
      'const fn = () => {\n' +
      '  const x = 1\n' +
      '  const y = 2\n' +
      '  return x + y\n' +
      '}\n' +
      'export const E1 = 1\n' +
      'export const E2 = 2\n',
    [out, changed] = styleTransform(src, 'sample.js')
  expect(changed).toBe(true)
  expect(out).toContain('// keep comment')
  expect(out).not.toContain('const b = 2')
  expect(out).not.toContain('const y = 2')
  expect(out).not.toContain('export const E2 = 2')
  expect(out).toContain('E2 = 2')
})

test('styleTransform drops dual export const + default with yuku scope analysis', () => {
  // Case A: simple single declarator, not referenced internally.
  const [simple_out] = styleTransform(
    'export const cookieRm = (name) => name\n\nexport default cookieRm\n',
    'rm.js'
  )
  expect(simple_out.trim()).toBe('export default (name) => name')

  // Case B: recursive reference keeps local const and removes duplicate named export.
  const [rec_out] = styleTransform(
    'export const walk = (n) => (n > 0 ? walk(n - 1) : 0)\nexport default walk\n',
    'walk.js'
  )
  expect(rec_out).toContain('const walk = (n) =>')
  expect(rec_out).not.toContain('export const walk')
  expect(rec_out).toContain('export default walk')

  // Case C: shadowed local variable must NOT be misclassified as internal reference.
  const [shadow_out] = styleTransform(
    'export const f = () => { const f = 1; return f }\nexport default f\n',
    'shadow.js'
  )
  expect(shadow_out.trim()).toBe('export default () => { const f = 1; return f }')

  // Case D: multi-declarator keeps sibling exports intact.
  const [multi_out] = styleTransform(
    'export const A = 1, f = () => A, B = 2\nexport default f\n',
    'multi.js'
  )
  expect(multi_out).toContain('export const A = 1, B = 2')
  expect(multi_out).toContain('export default () => A')
})

test('hookPreCommit auto-fixes and re-stages dirty JS files', () => {
  const dir = tmpMake()
  try {
    spawnSync('git', ['init', '-b', 'main'], { cwd: dir })
    writeFileSync(
      join(dir, 'sample.js'),
      'const a = 1\nconst b = 2\nexport const fn = () => a + b\nexport default fn\n'
    )
    spawnSync('git', ['add', 'sample.js'], { cwd: dir })
    expect(hookPreCommit(dir)).toBe(0)
    const fixed = readFileSync(join(dir, 'sample.js'), 'utf8'),
      staged = spawnSync('git', ['show', ':sample.js'], {
        cwd: dir,
        encoding: 'utf8'
      }).stdout
    expect(fixed).not.toContain('export const fn')
    expect(fixed).toContain('export default () => a + b')
    expect(staged).toBe(fixed)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
