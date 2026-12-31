import { expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import kill, { KILL_DIR, KILL_WAIT, KILL_WRITE, pidAlive, pidFileOf } from '../index.js'

test('pidFileOf is deterministic and avoids basename collisions', () => {
  const dir = '/tmp/test-pid',
    a1 = pidFileOf('/tmp/x/demo', dir),
    a2 = pidFileOf('/tmp/x/demo', dir),
    b = pidFileOf('/tmp/y/demo', dir)
  expect(a1).toBe(a2)
  expect(a1).not.toBe(b)
  expect(a1.startsWith(dir + '/demo-')).toBe(true)
  expect(a1.endsWith('.pid')).toBe(true)
})

test('kill stops an existing process from the PID file and waits for exit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anydb-kill-test-')),
    root = join(dir, 'app'),
    pid_file = pidFileOf(root, dir),
    child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore'
    })
  try {
    writeFileSync(pid_file, String(child.pid) + '\n')
    expect(pidAlive(child.pid)).toBe(true)
    const [out_file, stopped] = await kill(root, [
      [KILL_DIR, dir],
      [KILL_WAIT, 50],
      [KILL_WRITE, false]
    ])
    expect(out_file).toBe(pid_file)
    expect(stopped).toBe(true)
    expect(pidAlive(child.pid)).toBe(false)
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  }
})

test('kill writes current pid and release removes it only when unchanged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anydb-kill-rel-')),
    root = join(dir, 'app')
  try {
    const [pid_file, stopped, release] = await kill(root, [
      [KILL_DIR, dir],
      [KILL_WAIT, 0],
      [KILL_WRITE, true]
    ])
    expect(stopped).toBe(false)
    expect(readFileSync(pid_file, 'utf8').trim()).toBe(String(process.pid))
    release()
    expect(existsSync(pid_file)).toBe(false)

    const [pid_file2, , release2] = await kill(root, [
      [KILL_DIR, dir],
      [KILL_WAIT, 0],
      [KILL_WRITE, true]
    ])
    writeFileSync(pid_file2, '999999\n')
    release2()
    expect(existsSync(pid_file2)).toBe(true)

    let scoped_file
    {
      using pid = await kill(join(dir, 'scoped'), [
        [KILL_DIR, dir],
        [KILL_WAIT, 0],
        [KILL_WRITE, true]
      ])
      scoped_file = pid[0]
      expect(existsSync(scoped_file)).toBe(true)
    }
    expect(existsSync(scoped_file)).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
