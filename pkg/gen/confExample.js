// AST-based configuration masker preserving URL schemes and structural syntax.
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { basename, extname, join, relative } from 'node:path'
import read from '@1-/read'
import write from '@3-/write'
import { parseSync } from 'oxc-parser'

const SKIP_NAME_SET = new Set(['.git', '.gitignore', '.DS_Store', 'node_modules']),
  JS_EXT_SET = new Set(['.js', '.mjs', '.cjs', '.ts']),
  KEY_PARENT_SET = new Set([
    'Property',
    'MethodDefinition',
    'PropertyDefinition',
    'ImportAttribute'
  ]),
  SRC_PARENT_SET = new Set([
    'ImportDeclaration',
    'ExportNamedDeclaration',
    'ExportAllDeclaration',
    'ImportExpression'
  ]),
  NUM_RE = /^-?[0-9]+(?:\.[0-9]+)?$/,
  HAN_RE = /\p{Script=Han}/u,
  ENV_LINE_RE = /^(\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(.*)$/,
  singleQuoteEscape = (val) =>
    "'" +
    val
      .replaceAll('\\', '\\\\')
      .replaceAll("'", "\\'")
      .replaceAll('\n', '\\n')
      .replaceAll('\r', '\\r') +
    "'",
  tplEscape = (val) =>
    val.replaceAll('\\', '\\\\').replaceAll('`', '\\`').replaceAll('${', '\\${'),
  skipLiteralCheck = (node, parent, key) => {
    if (!parent) return false
    if (key === 'source' && SRC_PARENT_SET.has(parent.type)) return true
    if (key === 'key' && !parent.computed && KEY_PARENT_SET.has(parent.type)) return true
    if (parent.type === 'ExpressionStatement' && parent.directive === node.value) return true
    return false
  },
  astWalk = (node, parent, key, code, span_li) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; ++i) astWalk(node[i], parent, key, code, span_li)
      return
    }
    const ntype = node.type
    if (!ntype) return
    if (ntype === 'Literal' && typeof node.value === 'string') {
      if (skipLiteralCheck(node, parent, key)) return
      const masked = strMask(node.value)
      if (masked === node.value) return
      const rep = code[node.start] === "'" ? singleQuoteEscape(masked) : JSON.stringify(masked)
      span_li.push([node.start, node.end, rep])
      return
    }
    if (ntype === 'TemplateLiteral') {
      const quasi_li = node.quasis ?? [],
        expr_li = node.expressions ?? []
      for (let i = 0; i < quasi_li.length; ++i) {
        const quasi = quasi_li[i],
          val = quasi.value?.cooked ?? quasi.value?.raw ?? ''
        if (!expr_li.length || val.length > 0) {
          const masked = strMask(val)
          if (masked !== val) span_li.push([quasi.start, quasi.end, tplEscape(masked)])
        }
      }
      for (let i = 0; i < expr_li.length; ++i)
        astWalk(expr_li[i], node, 'expressions', code, span_li)
      return
    }
    for (const [child_key, child_val] of Object.entries(node)) {
      if (child_key === 'type' || child_key === 'start' || child_key === 'end') continue
      if (child_val && typeof child_val === 'object')
        astWalk(child_val, node, child_key, code, span_li)
    }
  },
  jsonMaskVal = (val) => {
    if (typeof val === 'string') return strMask(val)
    if (Array.isArray(val)) return val.map(jsonMaskVal)
    if (val && typeof val === 'object') {
      const out = {}
      for (const [k, v] of Object.entries(val)) out[k] = jsonMaskVal(v)
      return out
    }
    return val
  },
  envValMask = (raw) => {
    const trimmed = raw.trim()
    if (!trimmed) return raw
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
    ) {
      const quote = trimmed[0],
        inner = trimmed.slice(1, -1)
      return quote + strMask(inner) + quote
    }
    if (NUM_RE.test(trimmed) || trimmed === 'true' || trimmed === 'false') return raw
    return strMask(trimmed)
  },
  isEnvFile = (file_path) => {
    const name = basename(file_path)
    return name === 'env' || name.startsWith('.env') || name.endsWith('.env')
  },
  fileMask = (file_path, code) => {
    const ext = extname(file_path)
    if (JS_EXT_SET.has(ext)) return jsConfMask(code, file_path)
    if (ext === '.json') return jsonConfMask(code)
    if (isEnvFile(file_path)) return envConfMask(code)
    throw Error('Unsupported config file type for masking: ' + file_path)
  },
  dirWalk = (dir, out_li) => {
    const entry_li = readdirSync(dir).sort()
    for (let i = 0; i < entry_li.length; ++i) {
      const name = entry_li[i]
      if (SKIP_NAME_SET.has(name)) continue
      const full = join(dir, name)
      if (statSync(full).isDirectory()) dirWalk(full, out_li)
      else out_li.push(full)
    }
  }

export const strMask = (val) => {
    if (HAN_RE.test(val) || val.includes(' ')) return val
    const idx = val.indexOf('://')
    return idx >= 0 ? val.slice(0, idx + 3) + 'xxx' : 'xxx'
  },
  jsConfMask = (code, file_path = 'conf.js') => {
    const parsed = parseSync(file_path, code)
    if (parsed.errors.length)
      throw Error('Failed to parse config ' + file_path + ': ' + parsed.errors[0].message)
    const span_li = []
    astWalk(parsed.program, null, '', code, span_li)
    if (!span_li.length) return code
    span_li.sort((a, b) => a[0] - b[0])
    let out = '',
      cursor = 0
    for (let i = 0; i < span_li.length; ++i) {
      const [start, end, rep] = span_li[i]
      out += code.slice(cursor, start) + rep
      cursor = end
    }
    return out + code.slice(cursor)
  },
  jsonConfMask = (code) => JSON.stringify(jsonMaskVal(JSON.parse(code)), null, 2) + '\n',
  envConfMask = (code) =>
    code
      .split('\n')
      .map((line) => {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#')) return line
        const m = ENV_LINE_RE.exec(line)
        if (!m) return line
        return m[1] + envValMask(m[2])
      })
      .join('\n'),
  confExampleGen = async (src_dir, dst_dir) => {
    if (!existsSync(src_dir) || !statSync(src_dir).isDirectory())
      throw Error('Source config directory not found: ' + src_dir)
    const src_li = [],
      rel_li = []
    dirWalk(src_dir, src_li)
    rmSync(dst_dir, { recursive: true, force: true })
    mkdirSync(dst_dir, { recursive: true })
    for (let i = 0; i < src_li.length; ++i) {
      const src_file = src_li[i],
        rel = relative(src_dir, src_file).replaceAll('\\', '/'),
        dst_file = join(dst_dir, rel),
        masked = fileMask(src_file, await read(src_file))
      await write(dst_file, masked)
      rel_li.push(rel)
    }
    return rel_li.sort()
  }

export default confExampleGen
