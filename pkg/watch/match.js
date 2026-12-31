// Shared extension and ignored-directory matching rules for file watchers.
export const DEFAULT_IGNORE_RE = /(?:^|\/)(?:node_modules|gen|dist|\.git|\.codegraph)(?:\/|$)/,
  DEFAULT_EXT_RE = /\.(?:js|sql)$/i

export default (rel_path = '', ext_re = DEFAULT_EXT_RE, ignore_re = DEFAULT_IGNORE_RE) => {
  const norm = rel_path.replaceAll('\\', '/')
  if (!norm || ignore_re.test(norm)) return false
  return ext_re.test(norm)
}
