// Native recursive fs.watch backend for macOS (FSEvents) and Windows (ReadDirectoryChangesW).
import { realpathSync, watch as fsWatch } from 'node:fs'
import { isAbsolute, normalize, relative, resolve, toNamespacedPath } from 'node:path'
import ERR from '@3-/log/ERR.js'

const IS_WIN = process.platform === 'win32',
  nativeRootResolve = (abs_dir) => {
    const norm = normalize(abs_dir)
    if (!IS_WIN) return norm
    try {
      return realpathSync.native(norm)
    } catch {
      return norm
    }
  },
  relNormalize = (native_root, raw_path) => {
    if (!raw_path) return ''
    let rel = String(raw_path)
    if (IS_WIN && isAbsolute(rel)) {
      const root_ns = normalize(toNamespacedPath(native_root)),
        cand_ns = normalize(toNamespacedPath(rel))
      rel = relative(root_ns, cand_ns)
    }
    return rel.replaceAll('\\', '/')
  },
  recursiveWatch = (dir, ignore_re, onEvent) => {
    const abs_dir = resolve(dir),
      native_root = nativeRootResolve(abs_dir),
      watcher = fsWatch(native_root, { persistent: true, recursive: true }, (_event, filename) => {
        const rel = relNormalize(native_root, filename)
        if (!rel || ignore_re.test(rel)) return
        onEvent(rel)
      })
    watcher.on('error', (err) => {
      if (err?.code === 'ENOENT' || err?.code === 'EACCES') return
      ERR('watch recursive error:', err)
    })
    const stop = async () => {
      watcher.close()
    }
    Object.defineProperty(stop, Symbol.asyncDispose, { value: stop })
    return stop
  }

export default recursiveWatch
