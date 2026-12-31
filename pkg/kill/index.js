// Per-ROOT PID file replacement helper stopping any existing instance before startup.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import log from '@3-/log'
import sleep from '@3-/sleep'
import write from '@3-/write'

const DEFAULT_TIMEOUT_MS = 3000,
  DEFAULT_WAIT_MS = 200,
  POLL_MS = 50,
  readPid = (pid_file) => {
    if (!existsSync(pid_file)) return 0
    try {
      const val = Number(readFileSync(pid_file, 'utf8').trim())
      return Number.isInteger(val) && val > 0 ? val : 0
    } catch {
      return 0
    }
  }

export const KILL_DIR = 0,
  KILL_TIMEOUT = 1,
  KILL_WAIT = 2,
  KILL_WRITE = 3,
  KILL_PID_FILE = 0,
  KILL_STOPPED = 1,
  KILL_RELEASE = 2

const KILL_DEF = [null, DEFAULT_TIMEOUT_MS, DEFAULT_WAIT_MS, true]

export const pidDir = () => join(process.env.XDG_RUNTIME_DIR || tmpdir(), 'anydb-pid'),
  pidFileOf = (root, dir = pidDir()) => {
    const abs_root = resolve(root),
      safe = basename(abs_root).replaceAll(/[^a-zA-Z0-9._-]/g, '_') || 'app',
      hash = createHash('sha256').update(abs_root).digest('base64url').slice(0, 12)
    return join(dir, safe + '-' + hash + '.pid')
  },
  pidAlive = (pid) => {
    try {
      process.kill(pid, 0)
      return true
    } catch (err) {
      return err?.code === 'EPERM'
    }
  },
  pidStop = async (pid, timeout_ms = DEFAULT_TIMEOUT_MS, wait_ms = DEFAULT_WAIT_MS) => {
    if (!pidAlive(pid)) return false
    log('stopping old pid ' + pid + ' (SIGTERM)')
    try {
      process.kill(pid, 'SIGTERM')
    } catch (err) {
      if (err?.code === 'ESRCH') return false
      throw err
    }
    const deadline = Date.now() + timeout_ms
    while (pidAlive(pid) && Date.now() < deadline) await sleep(POLL_MS)
    if (pidAlive(pid)) {
      log('old pid ' + pid + ' still running, sending SIGKILL')
      try {
        process.kill(pid, 'SIGKILL')
      } catch (err) {
        if (err?.code !== 'ESRCH') throw err
      }
      const kill_deadline = Date.now() + timeout_ms
      while (pidAlive(pid) && Date.now() < kill_deadline) await sleep(POLL_MS)
    }
    log('old pid ' + pid + ' exited, waiting ' + wait_ms + 'ms')
    if (wait_ms > 0) await sleep(wait_ms)
    return true
  }

export default async (root, opt_li = []) => {
  let cfg = KILL_DEF
  if (opt_li?.length) {
    cfg = KILL_DEF.slice()
    for (const [k, v] of opt_li) cfg[k] = v
  }
  const [raw_dir, raw_timeout, raw_wait, raw_write] = cfg,
    dir = raw_dir ?? pidDir(),
    timeout_ms = Number(raw_timeout),
    wait_ms = Number(raw_wait),
    should_write = Boolean(raw_write),
    pid_file = pidFileOf(root, dir),
    old_pid = readPid(pid_file)
  let stopped = false
  if (old_pid && old_pid !== process.pid) {
    if (pidAlive(old_pid)) {
      stopped = await pidStop(old_pid, timeout_ms, wait_ms)
    } else {
      log('clearing stale pid file for dead pid ' + old_pid)
    }
  }
  const self_pid = String(process.pid),
    release = () => {
      if (readPid(pid_file) === process.pid) {
        try {
          unlinkSync(pid_file)
        } catch {}
      }
    },
    out = [pid_file, stopped, release]
  if (should_write) {
    mkdirSync(dir, { recursive: true })
    await write(pid_file, self_pid + '\n')
    log('pid=' + self_pid + ' -> ' + pid_file)
    process.once('exit', release)
  }
  Object.defineProperty(out, Symbol.dispose, { value: release })
  return out
}
