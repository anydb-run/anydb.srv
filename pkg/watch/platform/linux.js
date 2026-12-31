// Per-directory fs.watch backend for Linux and platforms without recursive fs.watch.
import { readdirSync, watch as fsWatch } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import ERR from '@3-/log/ERR.js'

const TRANSIENT_CODES = new Set(['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR']),
  toRelPosix = (abs_root, full_path) => relative(abs_root, full_path).replaceAll('\\', '/'),
  subtreeDrop = (watcher_map, dir_path) => {
    const prefix = dir_path.endsWith(sep) ? dir_path : dir_path + sep
    for (const [key, watcher] of watcher_map) {
      if (key === dir_path || key.startsWith(prefix)) {
        watcher.close()
        watcher_map.delete(key)
      }
    }
  },
  linuxWatch = (dir, ignore_re, onEvent) => {
    const abs_root = resolve(dir),
      watcher_map = new Map()
    let closed = false

    const handleRename = async (parent_dir, name) => {
        if (closed) return
        const full_path = join(parent_dir, name),
          rel = toRelPosix(abs_root, full_path)
        if (!rel || ignore_re.test(rel)) return
        try {
          const st = await lstat(full_path)
          if (closed) return
          if (st.isDirectory()) {
            const added_li = attachTree(full_path, true)
            for (let i = 0; i < added_li.length; ++i) onEvent(added_li[i])
            return
          }
          onEvent(rel)
        } catch (err) {
          if (err?.code === 'ENOENT') {
            subtreeDrop(watcher_map, full_path)
            onEvent(rel)
            return
          }
          if (!TRANSIENT_CODES.has(err?.code)) ERR('watch lstat error:', err)
        }
      },
      attachTree = (dir_path, emit_files = false) => {
        if (closed || watcher_map.has(dir_path)) return []
        const root_rel = toRelPosix(abs_root, dir_path)
        if (root_rel && ignore_re.test(root_rel)) return []
        let watcher
        try {
          watcher = fsWatch(dir_path, { persistent: true }, (event, name) => {
            if (closed || !name) return
            const entry_name = String(name),
              full_path = join(dir_path, entry_name),
              rel = toRelPosix(abs_root, full_path)
            if (!rel || ignore_re.test(rel)) return
            if (event === 'rename') {
              handleRename(dir_path, entry_name)
              return
            }
            onEvent(rel)
          })
        } catch (err) {
          if (!TRANSIENT_CODES.has(err?.code)) ERR('watch open error:', err)
          return []
        }
        watcher.on('error', (err) => {
          subtreeDrop(watcher_map, dir_path)
          if (!TRANSIENT_CODES.has(err?.code)) ERR('watch dir error:', err)
        })
        watcher_map.set(dir_path, watcher)
        const found_li = []
        let entry_li = []
        try {
          entry_li = readdirSync(dir_path, { withFileTypes: true })
        } catch {
          return found_li
        }
        for (let i = 0; i < entry_li.length; ++i) {
          const entry = entry_li[i],
            child_path = join(dir_path, entry.name),
            child_rel = toRelPosix(abs_root, child_path)
          if (!child_rel || ignore_re.test(child_rel)) continue
          if (entry.isDirectory()) {
            found_li.push(...attachTree(child_path, emit_files))
          } else if (emit_files) {
            found_li.push(child_rel)
          }
        }
        return found_li
      }

    attachTree(abs_root, false)
    const stop = async () => {
      if (closed) return
      closed = true
      for (const watcher of watcher_map.values()) watcher.close()
      watcher_map.clear()
    }
    Object.defineProperty(stop, Symbol.asyncDispose, { value: stop })
    return stop
  }

export default linuxWatch
