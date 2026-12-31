import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import confExampleGen, { envConfMask, jsConfMask, jsonConfMask, strMask } from '../confExample.js'

const tmpMake = () => mkdtempSync(join(tmpdir(), 'anydb-conf-ex-'))

test('strMask preserves URL schemes, Chinese characters, and strings with spaces', () => {
  expect(strMask('https://api.example.com/v1')).toBe('https://xxx')
  expect(strMask('http://127.0.0.1:49000')).toBe('http://xxx')
  expect(strMask('postgresql://user:pass@host:5432/db?sslmode=require')).toBe('postgresql://xxx')
  expect(strMask('我的站点')).toBe('我的站点')
  expect(strMask('AnyDB Demo')).toBe('AnyDB Demo')
  expect(strMask('hello world')).toBe('hello world')
  expect(strMask('')).toBe('xxx')
  expect(strMask('secret-token')).toBe('xxx')
})

test('jsConfMask masks values via AST while preserving imports, keys, numbers, and comments', () => {
  const src = [
      "'use strict'",
      "import foo from './base.js'",
      '// 中文注释保留',
      "export const PASS = 's3cr3t',",
      "  PG_URL = 'postgresql://postgres:' + PASS + '@127.0.0.1:45432/anydb',",
      '  API = "https://api.real.example",',
      '  PORT = 45432,',
      '  ENABLED = true,',
      "  EMPTY = '',",
      "  TITLE = '我的站点',",
      "  LABEL = 'AnyDB Demo',",
      "  OBJ = { 'plain-key': 'val', 'url-key': 'http://inner.local', num: 1 },",
      '  TPL_PLAIN = `http://127.0.0.1:49002`,',
      '  TPL_EXPR = `postgresql://user:${PASS}@db.local`,',
      '  TPL_MSG = `你好 ${PASS} hello world`,',
      '  TPL_SUFFIX = `${foo}/api`'
    ].join('\n'),
    out = jsConfMask(src, 'dev.js')
  expect(out).toContain("'use strict'")
  expect(out).toContain("import foo from './base.js'")
  expect(out).toContain('// 中文注释保留')
  expect(out).toContain("PASS = 'xxx'")
  expect(out).toContain("PG_URL = 'postgresql://xxx' + PASS + 'xxx'")
  expect(out).toContain('API = "https://xxx"')
  expect(out).toContain('PORT = 45432')
  expect(out).toContain('ENABLED = true')
  expect(out).toContain("EMPTY = 'xxx'")
  expect(out).toContain("TITLE = '我的站点'")
  expect(out).toContain("LABEL = 'AnyDB Demo'")
  expect(out).toContain("'plain-key': 'xxx'")
  expect(out).toContain("'url-key': 'http://xxx'")
  expect(out).toContain('num: 1')
  expect(out).toContain('TPL_PLAIN = `http://xxx`')
  expect(out).toContain('TPL_EXPR = `postgresql://xxx${PASS}xxx`')
  expect(out).toContain('TPL_MSG = `你好 ${PASS} hello world`')
  expect(out).toContain('TPL_SUFFIX = `${foo}xxx`')
  expect(out).not.toContain('s3cr3t')
  expect(out).not.toContain('api.real.example')
  expect(out).not.toContain('inner.local')
  expect(out).not.toContain('db.local')
})

test('jsonConfMask masks string values while keeping keys, numbers, booleans, Chinese, and spaces', () => {
  const out = jsonConfMask(
      JSON.stringify({
        endpoint: 'https://s3.real.com',
        secret: 'abc',
        title: '我的站点',
        desc: 'hello world',
        port: 9000,
        tls: true,
        list: ['http://a.com', 'plain', 'AnyDB Demo', 42]
      })
    ),
    parsed = JSON.parse(out)
  expect(parsed).toEqual({
    endpoint: 'https://xxx',
    secret: 'xxx',
    title: '我的站点',
    desc: 'hello world',
    port: 9000,
    tls: true,
    list: ['http://xxx', 'xxx', 'AnyDB Demo', 42]
  })
})

test('envConfMask keeps comments, numeric ports, booleans, Chinese, and spaces while masking secrets and URLs', () => {
  const src = [
      '# database settings',
      'POSTGRES_PASSWORD=9209f4a4f0f17eda1925b9557819cd07',
      'PG_PORT=45432',
      'DEBUG=false',
      'SITE_NAME=我的站点',
      'APP_LABEL="AnyDB Demo"',
      'S3_ENDPOINT="http://127.0.0.1:49000"',
      "export API_URL='https://api.example.com'",
      'EMPTY='
    ].join('\n'),
    out = envConfMask(src)
  expect(out).toBe(
    [
      '# database settings',
      'POSTGRES_PASSWORD=xxx',
      'PG_PORT=45432',
      'DEBUG=false',
      'SITE_NAME=我的站点',
      'APP_LABEL="AnyDB Demo"',
      'S3_ENDPOINT="http://xxx"',
      "export API_URL='https://xxx'",
      'EMPTY='
    ].join('\n')
  )
})

test('confExampleGen skips .git/.gitignore, cleans stale files, and masks all configs', async () => {
  const root = tmpMake(),
    src = join(root, 'conf'),
    dst = join(root, 'conf.example')
  try {
    mkdirSync(join(src, '.git'), { recursive: true })
    mkdirSync(join(src, 'docker'), { recursive: true })
    mkdirSync(dst, { recursive: true })
    writeFileSync(join(src, '.git/HEAD'), 'ref: refs/heads/main\n')
    writeFileSync(join(src, '.gitignore'), '.DS_Store\n')
    writeFileSync(
      join(src, 'dev.js'),
      "export const PG_URL = 'postgresql://u:p@h/d', S3_SECRET_KEY = 'topsecret'\n"
    )
    writeFileSync(
      join(src, 'cloudflare.js'),
      "export const SRV_API = 'https://cf.example.com'\n"
    )
    writeFileSync(join(src, 'docker/env'), 'POSTGRES_PASSWORD=realpass\nPG_PORT=45432\n')
    writeFileSync(join(dst, 'stale.js'), 'export const OLD = 1\n')

    const files = await confExampleGen(src, dst)
    expect(files).toEqual(['cloudflare.js', 'dev.js', 'docker/env'])
    expect(existsSync(join(dst, '.git'))).toBe(false)
    expect(existsSync(join(dst, '.gitignore'))).toBe(false)
    expect(existsSync(join(dst, 'stale.js'))).toBe(false)
    expect(readFileSync(join(dst, 'dev.js'), 'utf8')).toBe(
      "export const PG_URL = 'postgresql://xxx', S3_SECRET_KEY = 'xxx'\n"
    )
    expect(readFileSync(join(dst, 'cloudflare.js'), 'utf8')).toBe(
      "export const SRV_API = 'https://xxx'\n"
    )
    expect(readFileSync(join(dst, 'docker/env'), 'utf8')).toBe(
      'POSTGRES_PASSWORD=xxx\nPG_PORT=45432\n'
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
