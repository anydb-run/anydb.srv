// Compile-time Markdown email template precompiler backed by @i18n.site/bfmt.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import read from '@1-/read'
import write from '@3-/write'
import { ESC_INLINE } from '@i18n.site/bfmt/esc.js'
import { varLi } from '@i18n.site/bfmt/parse.js'
import { toJs } from '@i18n.site/bfmt/toJs.js'
import { inlineMdFormat, mdToPlainText, mdToStyledHtml } from './mailStyle.js'
import { MOD_DIR, MOD_NAME } from './scan.js'

const PLACEHOLDER_RE = /\$(?:\{([^}\\]+)\}|\[([^\]\\]+)\])/g,
  isDir = (path) => existsSync(path) && statSync(path).isDirectory(),
  dirList = (dir) => (isDir(dir) ? readdirSync(dir).sort() : []),
  toRawSlots = (tpl) => tpl.replaceAll(PLACEHOLDER_RE, (_, a, b) => '$[' + (a ?? b) + ']'),
  toEscSlots = (tpl) => tpl.replaceAll(PLACEHOLDER_RE, (_, a, b) => '${' + (a ?? b) + '}'),
  htmlEscStatic = (str) =>
    str
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;'),
  inlineMdToHtml = (line) => {
    // Split out bfmt placeholders so static text is HTML-escaped while slots stay intact.
    const part_li = []
    let last = 0
    for (const m of line.matchAll(PLACEHOLDER_RE)) {
      if (m.index > last) part_li.push([false, line.slice(last, m.index)])
      part_li.push([true, m[0]])
      last = m.index + m[0].length
    }
    if (last < line.length) part_li.push([false, line.slice(last)])
    let merged = ''
    for (let i = 0; i < part_li.length; ++i) {
      const [is_slot, val] = part_li[i]
      merged += is_slot ? val : htmlEscStatic(val)
    }
    return inlineMdFormat(merged)
  },
  mdMailParse = (raw) => {
    const norm = String(raw ?? '')
        .replaceAll('\r\n', '\n')
        .replaceAll('\r', '\n'),
      line_li = norm.split('\n')
    let subject = '',
      body_start = 0
    for (let i = 0; i < line_li.length; ++i) {
      const trimmed = line_li[i].trim()
      if (!trimmed) continue
      subject = trimmed.startsWith('# ') ? trimmed.slice(2).trim() : trimmed
      body_start = i + 1
      break
    }
    const body_md = line_li.slice(body_start).join('\n').trim()
    return [subject, body_md]
  },
  mailDirScan = async (i18n_dir, prefix, into_map) => {
    if (!isDir(i18n_dir)) return
    for (const lang of dirList(i18n_dir)) {
      const mail_dir = join(i18n_dir, lang, 'mail')
      if (!isDir(mail_dir)) continue
      for (const entry of dirList(mail_dir)) {
        const full = join(mail_dir, entry)
        if (isDir(full) && !prefix) {
          for (const sub of dirList(full)) {
            if (!sub.endsWith('.md')) continue
            const key = entry + '.' + sub.slice(0, -3),
              [subject, body_md] = mdMailParse(await read(join(full, sub)))
            let lang_map = into_map.get(key)
            if (!lang_map) {
              lang_map = new Map()
              into_map.set(key, lang_map)
            }
            lang_map.set(lang, [subject, body_md])
          }
          continue
        }
        if (!entry.endsWith('.md')) continue
        const stem = entry.slice(0, -3),
          key = prefix ? prefix + '.' + stem : stem,
          [subject, body_md] = mdMailParse(await read(full))
        let lang_map = into_map.get(key)
        if (!lang_map) {
          lang_map = new Map()
          into_map.set(key, lang_map)
        }
        lang_map.set(lang, [subject, body_md])
      }
    }
  },
  fnCodeWrap = (code, var_li) => (var_li.length === 0 ? '()=>' + code : code)

export const mailTplCollect = async (app_dir, mod_order_li) => {
    const tpl_map = new Map()
    for (const mod of mod_order_li)
      await mailDirScan(join(mod[MOD_DIR], 'i18n'), mod[MOD_NAME], tpl_map)
    if (app_dir) await mailDirScan(join(app_dir, 'i18n'), '', tpl_map)
    return tpl_map
  },
  mailTplEmit = async (app_dir, mod_order_li, out_dir) => {
    const tpl_map = await mailTplCollect(app_dir, mod_order_li),
      key_li = [...tpl_map.keys()].sort(),
      entry_li = []
    let has_esc = false
    for (const tpl_key of key_li) {
      const lang_map = tpl_map.get(tpl_key),
        lang_li = [...lang_map.keys()].sort(),
        src_lang = lang_map.has('zh') ? 'zh' : lang_map.has('en') ? 'en' : lang_li[0],
        [src_sub, src_body] = lang_map.get(src_lang),
        var_li = [...new Set([...varLi(toRawSlots(src_sub)), ...varLi(toRawSlots(src_body))])],
        lang_entry_li = []
      for (const lang of lang_li) {
        const [subject, body_md] = lang_map.get(lang),
          [sub_code] = toJs(toRawSlots(subject), var_li),
          [txt_code] = toJs(toRawSlots(mdToPlainText(body_md)), var_li),
          [html_code, esc_used] = toJs(
            toEscSlots(mdToStyledHtml(body_md, inlineMdToHtml)),
            var_li
          )
        if (esc_used) has_esc = true
        lang_entry_li.push(
          '[' +
            JSON.stringify(lang) +
            ',[' +
            fnCodeWrap(sub_code, var_li) +
            ',' +
            fnCodeWrap(txt_code, var_li) +
            ',' +
            fnCodeWrap(html_code, var_li) +
            ']]'
        )
      }
      entry_li.push(
        '[' +
          JSON.stringify(tpl_key) +
          ',[' +
          JSON.stringify(var_li) +
          ',new Map([' +
          lang_entry_li.join(',') +
          '])]] '
      )
    }
    const code =
        '// Generated by @anydb.run/gen. Do not edit.\n' +
        (has_esc ? ESC_INLINE + ';\n' : '') +
        'const MAIL_TPL = new Map([\n  ' +
        entry_li.join(',\n  ') +
        '\n])\n\nexport default MAIL_TPL\n',
      out_file = join(out_dir, 'mail.js')
    await write(out_file, code)
    return out_file
  }
