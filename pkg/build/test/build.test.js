import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import buildRun, { BUILD_OPT_PROD_EVT, BUILD_OPT_SRV_API } from '../index.js'

test('buildRun replaces evt_id.dev.js with static evt_id.prod.js and isolates target externals', async () => {
  const dir = mkdtempSync(join(import.meta.dirname, '.tmp-build-')),
    mock_pg = join(dir, 'node_modules/@anydb.run/pg')
  try {
    mkdirSync(mock_pg, { recursive: true })
    writeFileSync(
      join(mock_pg, 'package.json'),
      JSON.stringify({
        name: '@anydb.run/pg',
        type: 'module',
        exports: {
          '.': {
            anydb: './anydb.js',
            workerd: './cf.js'
          }
        }
      })
    )
    writeFileSync(join(mock_pg, 'anydb.js'), 'export default () => "anydb"\n')
    writeFileSync(
      join(mock_pg, 'cf.js'),
      'import { connect } from "cloudflare:sockets"\nexport default () => connect\n'
    )
    writeFileSync(join(dir, 'evt_id.dev.js'), 'export const EVT_FOO = await Promise.resolve(999)\n')
    writeFileSync(join(dir, 'evt_id.prod.js'), 'export const EVT_FOO = 42\n')
    writeFileSync(
      join(dir, 'worker.js'),
      "import { EVT_FOO } from './evt_id.dev.js'\n" +
        "import pg from '@anydb.run/pg'\n" +
        'export default { async fetch(req, env) { return new Response(String(EVT_FOO) + ":" + __SRV_API__ + ":" + typeof pg) } }\n'
    )
    const prod_evt = join(dir, 'evt_id.prod.js'),
      [cf_path] = await buildRun(dir, false, 'dist/cf', [
        [BUILD_OPT_PROD_EVT, prod_evt],
        [BUILD_OPT_SRV_API, 'https://api.example.com']
      ]),
      [anydb_path] = await buildRun(dir, true, 'dist/anydb', [
        [BUILD_OPT_PROD_EVT, prod_evt],
        [BUILD_OPT_SRV_API, 'https://api.example.com']
      ]),
      cf_text = readFileSync(cf_path, 'utf8'),
      anydb_text = readFileSync(anydb_path, 'utf8')
    expect(cf_text).toContain('42')
    expect(cf_text).not.toContain('999')
    expect(cf_text).toContain('cloudflare:sockets')
    expect(anydb_text).toContain('42')
    expect(anydb_text).toContain('https://api.example.com')
    expect(anydb_text).not.toContain('cloudflare:sockets')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
