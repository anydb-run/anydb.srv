// Zero-third-party directory watcher and child-process restarter with dynamic platform loading.
import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import log from '@3-/log'
import watchMatch, { DEFAULT_EXT_RE, DEFAULT_IGNORE_RE } from './match.js'

const DEFAULT_DEBOUNCE_MS = 150,
  DEFAULT_KILL_TIMEOUT_MS = 3000,
  optUnpack = (def_li, opt_li) => {
    if (!opt_li?.length) return def_li
    const cfg = def_li.slice()
    for (const [k, v] of opt_li) cfg[k] = v
    return cfg
  },
  isRecursiveUnsupported = (err) =>
    err?.code === 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' || err?.code === 'ENOSYS',
  backendOpen = async (abs_dir, ignore_re, onEvent) => {
    if (process.platform === 'darwin' || process.platform === 'win32') {
      const { default: recursiveWatch } = await import('./platform/recursive.js')
      try {
        return recursiveWatch(abs_dir, ignore_re, onEvent)
      } catch (err) {
        if (!isRecursiveUnsupported(err)) throw err
      }
    }
    const { default: linuxWatch } = await import('./platform/linux.js')
    return linuxWatch(abs_dir, ignore_re, onEvent)
  },
  childStop = (child, timeout_ms) =>
    new Promise((done) => {
      if (!child || child.exitCode !== null || child.signalCode !== null) {
        done()
        return
      }
      const timer = setTimeout(() => {
          child.kill('SIGKILL')
        }, timeout_ms),
        onExit = () => {
          clearTimeout(timer)
          done()
        }
      child.once('exit', onExit)
      child.kill('SIGTERM')
    })

export { watchMatch }

export const WATCH_IGNORE = 0,
  WATCH_EXT = 1,
  WATCH_DEBOUNCE = 2,
  WATCH_KILL_TIMEOUT = 3

const WATCH_DEF = [DEFAULT_IGNORE_RE, DEFAULT_EXT_RE, DEFAULT_DEBOUNCE_MS, DEFAULT_KILL_TIMEOUT_MS]

export const watchDir = async (dir, onChange, opt_li = []) => {
  const abs_dir = resolve(dir),
    [ignore_re, ext_re, raw_debounce] = optUnpack(WATCH_DEF, opt_li),
    debounce_ms = Number(raw_debounce)
  let timer = null,
    last_path = ''
  const onEvent = (rel_path) => {
      if (!watchMatch(rel_path, ext_re, ignore_re)) return
      last_path = rel_path
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        const changed = last_path
        timer = null
        last_path = ''
        onChange(changed)
      }, debounce_ms)
    },
    stopBackend = await backendOpen(abs_dir, ignore_re, onEvent),
    stop = async () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      await stopBackend()
    }
  Object.defineProperty(stop, Symbol.asyncDispose, { value: stop })
  return stop
}

export default async (dir, cmd, arg_li = [], opt_li = []) => {
  const abs_dir = resolve(dir),
    kill_timeout = Number(optUnpack(WATCH_DEF, opt_li)[WATCH_KILL_TIMEOUT])
  let child = null,
    stopping = false,
    restarting = false,
    pending_path = ''
  const spawnChild = () => {
      if (stopping) return
      const active = spawn(cmd, arg_li, { stdio: 'inherit' })
      child = active
      active.on('exit', () => {
        if (child === active) child = null
      })
    },
    restart = async (rel_path) => {
      if (stopping) return
      if (restarting) {
        pending_path = rel_path
        return
      }
      restarting = true
      try {
        log('change detected (' + rel_path + '), restarting...')
        const prev = child
        child = null
        await childStop(prev, kill_timeout)
        spawnChild()
      } finally {
        restarting = false
      }
      if (pending_path && !stopping) {
        const next = pending_path
        pending_path = ''
        await restart(next)
      }
    },
    stopWatch = await watchDir(
      abs_dir,
      (rel_path) => {
        restart(rel_path)
      },
      opt_li
    ),
    shutdown = async () => {
      if (stopping) return
      stopping = true
      await stopWatch()
      await childStop(child, kill_timeout)
      process.exit(0)
    }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  spawnChild()
  log('watching ' + join(abs_dir, '**/*.{js,sql}') + ' (ignoring node_modules/)')
  await new Promise(() => {})
}
