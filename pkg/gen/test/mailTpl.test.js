import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mailTplEmit } from '../mailTpl.js'

test('mailTplEmit precompiles i18n templates with /Users/z/i/srv styling and zero bfmt runtime deps', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anydb-mailtpl-')),
    mod_dir = join(dir, 'mod/auth'),
    out_dir = join(dir, 'gen')
  try {
    mkdirSync(join(mod_dir, 'i18n/zh/mail'), { recursive: true })
    mkdirSync(join(mod_dir, 'i18n/en/mail'), { recursive: true })
    mkdirSync(out_dir, { recursive: true })
    writeFileSync(
      join(mod_dir, 'i18n/zh/mail/signup.md'),
      '[${host}] 验证码 ${code}\n\n验证码: **${code}**\n\n1. 访问 [${host}](https://${host})\n'
    )
    writeFileSync(
      join(mod_dir, 'i18n/en/mail/signup.md'),
      '# [${host}] Code ${code}\n\nCode: **${code}**\n\nVisit [${host}](https://${host})\n'
    )
    const mod_entry = ['auth', '', mod_dir],
      out_file = await mailTplEmit(dir, [mod_entry], out_dir),
      src = readFileSync(out_file, 'utf8')
    expect(src).not.toContain('@i18n.site/bfmt')

    const tpl_map = (await import(pathToFileURL(out_file).href)).default,
      [var_li, lang_map] = tpl_map.get('auth.signup')
    expect(var_li).toEqual(['host', 'code'])

    const [zhSub, zhTxt, zhHtml] = lang_map.get('zh'),
      [enSub, enTxt, enHtml] = lang_map.get('en'),
      evil_host = '<script>&"x"</script>'
    expect(zhSub('example.com', '123456')).toBe('[example.com] 验证码 123456')
    expect(zhTxt('example.com', '123456')).toContain('123456')
    expect(zhTxt('example.com', '123456')).toContain('example.com')
    expect(zhTxt('example.com', '123456')).not.toContain('https://example.com')
    expect(zhHtml('example.com', '123456')).toContain('border:2px solid #000')
    expect(zhHtml('example.com', '123456')).toContain('<ol style=')
    expect(zhHtml('example.com', '123456')).toContain('<li style=')
    expect(zhHtml('example.com', '123456')).toContain('<a href="https://example.com"')
    expect(zhSub(evil_host, '123456')).toBe('[<script>&"x"</script>] 验证码 123456')
    expect(zhTxt(evil_host, '123456')).not.toContain('&lt;script&gt;')
    expect(zhHtml(evil_host, '123456')).toContain(
      '<a href="https://&lt;script&gt;&amp;&quot;x&quot;&lt;/script&gt;"'
    )
    expect(enSub('example.com', '654321')).toBe('[example.com] Code 654321')
    expect(enTxt('example.com', '654321')).toContain('Visit example.com')
    expect(enHtml('example.com', '654321')).toContain('border:2px solid #000')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
