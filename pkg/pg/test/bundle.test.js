import { expect, test } from 'bun:test'
import { basename, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { rolldown } from 'rolldown'

const sql = 'import open from "@anydb.run/pg/sql";',
  legacy = 'import open from "@anydb.run/pg";',
  basic =
    sql +
    'export default async env => { const [query,end] = await open(env.PG); try {return await query("SELECT 1")} finally {await end()} }',
  build = async (conditions, contents, minify) => {
    const virtual_id = resolve(import.meta.dirname, '../probe.js')
    await using bundle = await rolldown({
      input: 'virtual:probe',
      platform: conditions.includes('node') ? 'node' : 'browser',
      external: ['cloudflare:sockets', 'node:net', 'node:tls'],
      resolve: {
        conditionNames: [...conditions, 'import', 'default']
      },
      plugins: [
        {
          name: 'probe',
          resolveId: (id) => (id === 'virtual:probe' ? virtual_id : null),
          load: (id) => (id === virtual_id ? contents : null)
        }
      ]
    })
    const { output } = await bundle.generate({
      format: 'esm',
      minify,
      codeSplitting: false
    })
    expect(output).toHaveLength(1)
    const [file] = output,
      input_li = Object.keys(file.modules).map((path) => basename(path)),
      size = Buffer.byteLength(file.code, 'utf8')
    return [file.code, size, input_li]
  },
  probe = async (label, conditions, contents) => {
    const [text, size, input_li] = await build(conditions, contents, true)
    if (process.env.PG_SIZE) {
      const [, raw] = await build(conditions, contents, false)
      console.log(label, raw, size, gzipSync(text).length, input_li.join(' '))
    }
    return [text, input_li]
  }

test('AnyDB bundled SQL excludes both network stacks, including dynamic imports', async () => {
  const [text, input_li] = await probe('anydb', ['anydb', 'workerd'], basic)
  expect(input_li).toContain('anydb.js')
  for (const module of [
    'pgConn',
    'pgAuth',
    'pgWire',
    'pgUrl',
    'sockCf',
    'sockNode',
    'pgUtil',
    'pgType',
    'd1Wrap',
    'pgWrap',
    'tag'
  ])
    expect(input_li).not.toContain(module + '.js')
  for (const token of ['SCRAM', 'cloudflare:sockets', 'node:net', 'node:tls'])
    expect(text).not.toContain(token)
})

test('network entries include only their own socket adapter', async () => {
  for (const condition_li of [['workerd'], [], ['node'], ['bun'], ['worker']]) {
    const cf = condition_li.includes('workerd'),
      [text, input_li] = await probe(condition_li[0] ?? 'default', condition_li, basic)
    expect(input_li).toContain(cf ? 'sockCf.js' : 'sockNode.js')
    expect(input_li).not.toContain(cf ? 'sockNode.js' : 'sockCf.js')
    for (const name of ['anydb.js', 'd1Wrap.js', 'pgWrap.js', 'tag.js'])
      expect(input_li).not.toContain(name)
    expect(text.includes('cloudflare:sockets')).toBe(cf)
    expect(text.includes('node:net')).toBe(!cf)
    expect(text.includes('node:tls')).toBe(!cf)
  }
})

test('optional tag and compatibility APIs stay outside the array path', async () => {
  const worker = ['workerd'],
    [, compat] = await probe(
      'compat',
      worker,
      legacy + 'export default async env => (await open(env.PG)).prepare("SELECT 1").first()'
    ),
    [, native] = await probe(
      'compat-anydb',
      ['anydb', 'workerd'],
      legacy + 'export default async env => (await open(env.PG)).prepare("SELECT 1").first()'
    ),
    [, batch] = await probe(
      'batch',
      worker,
      legacy +
        'export default async env => { const db=await open(env.PG); return db.batch([db.prepare("SELECT 1")]) }'
    ),
    [, tag] = await probe(
      'tag',
      worker,
      legacy +
        'import tag from "@anydb.run/pg/tag"; export default async env => tag(await open(env.PG))`SELECT 1`'
    ),
    [, big] = await probe(
      'u64',
      ['anydb'],
      sql +
        'export default async env => {const [query] = await open(env.PG); return query("SELECT id FROM t",[],[["id",BigInt]])}'
    )
  expect(compat).not.toContain('tag.js')
  expect(native).toContain('d1Wrap.js')
  expect(native).not.toContain('pgConn.js')
  expect(native).not.toContain('sockCf.js')
  expect(batch).toContain('pgWrap.js')
  expect(tag).toContain('tag.js')
  expect(big).not.toContain('pgConn.js')
})
