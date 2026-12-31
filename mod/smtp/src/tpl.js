// Zero-dependency runtime language picker and custom DB mail template renderer.
import { inlineMdFormat, mdToPlainText, mdToStyledHtml } from '@anydb.run/gen/mailStyle.js'
import { schemaTable } from '@anydb.run/pg/schema'

const PLACEHOLDER_RE = /\$(?:\{([^}\\]+)\}|\[([^\]\\]+)\])/g,
  htmlEsc = (val = '') =>
    val
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;'),
  slotReplace = (tpl = '', val_map, escape) =>
    tpl.replaceAll(PLACEHOLDER_RE, (_, a, b) => {
      const name = a ?? b,
        raw = val_map.has(name) ? (val_map.get(name) ?? '') : ''
      return escape ? htmlEsc(String(raw)) : raw
    }),
  inlineMdHtml = (line, val_map) => {
    const part_li = []
    let last = 0
    for (const m of line.matchAll(PLACEHOLDER_RE)) {
      if (m.index > last) part_li.push(htmlEsc(line.slice(last, m.index)))
      const name = m[1] ?? m[2]
      part_li.push(val_map.has(name) ? htmlEsc(val_map.get(name)) : '')
      last = m.index + m[0].length
    }
    if (last < line.length) part_li.push(htmlEsc(line.slice(last)))
    return inlineMdFormat(part_li.join(''))
  },
  tagMatch = (tag, norm_map) => {
    if (norm_map.has(tag)) return norm_map.get(tag)
    const dash = tag.indexOf('-')
    if (dash !== -1) {
      const base = tag.slice(0, dash)
      if (norm_map.has(base)) return norm_map.get(base)
    }
    return ''
  }

export const langPick = (accept_lang = '', avail_li) => {
    if (!avail_li?.length) return ''
    if (avail_li.length === 1) return avail_li[0]
    const norm_map = new Map()
    for (let i = 0; i < avail_li.length; ++i) norm_map.set(avail_li[i].toLowerCase(), avail_li[i])
    const pref_li = accept_lang
      .split(',')
      .values()
      .map((part) => {
        const trimmed = part.trim(),
          semi = trimmed.indexOf(';')
        if (semi === -1) return [trimmed.toLowerCase(), 1]
        const tag = trimmed.slice(0, semi).trim().toLowerCase(),
          rest = trimmed.slice(semi + 1).split(';')
        let q = 1
        for (let i = 0; i < rest.length; ++i) {
          const s = rest[i].trim()
          if (s.startsWith('q=')) {
            const parsed = Number(s.slice(2))
            if (!Number.isNaN(parsed)) q = parsed
          }
        }
        return [tag, q]
      })
      .filter(([tag]) => Boolean(tag))
      .toArray()
      .sort((a, b) => b[1] - a[1])
    return (
      pref_li
        .values()
        .map(([tag]) => tagMatch(tag, norm_map))
        .find(Boolean) ||
      norm_map.get('zh') ||
      norm_map.get('en') ||
      avail_li[0]
    )
  },
  customTplRender = (subject_tpl, body_md, var_name_li, arg_li) => {
    const val_map = new Map()
    for (let i = 0; i < var_name_li.length; ++i) val_map.set(var_name_li[i], arg_li[i])
    return [
      slotReplace(subject_tpl, val_map, false),
      mdToPlainText(slotReplace(body_md, val_map, false)),
      mdToStyledHtml(body_md, (line) => inlineMdHtml(line, val_map))
    ]
  },
  mailRender = async (query, schema, tpl_key, arg_li, accept_lang, mail_tpl_map) => {
    const sys_entry = mail_tpl_map?.get(tpl_key),
      var_li = sys_entry ? sys_entry[0] : [],
      sys_lang_map = sys_entry ? sys_entry[1] : null,
      row_li = await query(
        'SELECT lang, subject, body FROM ' + schemaTable(schema, 'smtp_tpl_by_key') + '($1)',
        [tpl_key]
      ),
      db_map = new Map()
    for (let i = 0; i < row_li.length; ++i) {
      const [lang, subject, body] = row_li[i]
      db_map.set(lang, [subject, body])
    }
    const avail_set = new Set()
    if (sys_lang_map) for (const lang of sys_lang_map.keys()) avail_set.add(lang)
    for (const lang of db_map.keys()) avail_set.add(lang)
    const picked = langPick(accept_lang, [...avail_set])
    if (!picked) throw Error('Mail template not found: ' + tpl_key)
    const db_hit = db_map.get(picked)
    if (db_hit) return customTplRender(db_hit[0], db_hit[1], var_li, arg_li)
    const [subFn, txtFn, htmlFn] = sys_lang_map.get(picked)
    return [subFn(...arg_li), txtFn(...arg_li), htmlFn(...arg_li)]
  }
