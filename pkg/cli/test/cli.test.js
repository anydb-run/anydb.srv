import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CERT_CA_CRT, CERT_LEAF_CRT } from '@anydb.run/cert/path'
import { hostsBlockClean, hostsBlockUpdate } from '../src/cmd/host.js'
import { certInit } from '../src/cmd/cert.js'
import devRun, { DEV_OPT_CERT_DIR, DEV_OPT_HTTPS, DEV_OPT_PORT } from '../src/cmd/dev.js'
import initRun, { tplCopy } from '../src/cmd/init.js'
import { deploySecretLi, deployTargetRun } from '../src/cmd/deploy.js'
import { confEnvLoad, mailTestToLoad } from '../src/lib/conf.js'

const tmpMake = () => mkdtempSync(join(tmpdir(), 'anydb-cli-')),
  BIN_PATH = resolve(import.meta.dirname, '../bin/anydb-srv.js'),
  SSLOPS_DIR = resolve(import.meta.dirname, '../../../sslops'),
  SSLOPS_COMPOSE = resolve(SSLOPS_DIR, 'docker/compose.yaml'),
  TPL_COMPOSE = resolve(import.meta.dirname, '../tpl/docker/compose.yaml')

test('hosts block update is idempotent, preserves outside lines, and rejects invalid domains', () => {
  const base = '127.0.0.1 localhost\n::1 localhost\n',
    once = hostsBlockUpdate(base, ['b.anydb.local', 'a.anydb.local']),
    twice = hostsBlockUpdate(once, ['a.anydb.local', 'c.anydb.local'])
  expect(twice).toContain('127.0.0.1 localhost\n::1 localhost')
  expect(twice).toContain(
    '# BEGIN anydb-srv\n127.0.0.1 a.anydb.local\n127.0.0.1 b.anydb.local\n127.0.0.1 c.anydb.local\n# END anydb-srv'
  )
  expect(twice.match(/# BEGIN anydb-srv/g)?.length).toBe(1)
  const dropped = hostsBlockUpdate(twice, [], ['b.anydb.local'])
  expect(dropped).not.toContain('b.anydb.local')
  expect(dropped).toContain('a.anydb.local')
  const cleaned = hostsBlockClean(dropped)
  expect(cleaned).not.toContain('anydb-srv')
  expect(cleaned).toContain('127.0.0.1 localhost')
  expect(() => hostsBlockUpdate(base, ['bad host!'])).toThrow()
  expect(() => hostsBlockUpdate(base, ['singlelabel'])).toThrow()
})

test('certInit generates valid WebCrypto CA + wildcard SAN certificate verified by X509Certificate and openssl', async () => {
  const dir = tmpMake()
  try {
    const paths = await certInit(dir),
      ca_x509 = new X509Certificate(readFileSync(paths[CERT_CA_CRT], 'utf8')),
      leaf_x509 = new X509Certificate(readFileSync(paths[CERT_LEAF_CRT], 'utf8')),
      verify = spawnSync(
        'openssl',
        ['verify', '-CAfile', paths[CERT_CA_CRT], paths[CERT_LEAF_CRT]],
        { encoding: 'utf8' }
      )
    expect(verify.status).toBe(0)
    expect(leaf_x509.verify(ca_x509.publicKey)).toBe(true)
    expect(leaf_x509.checkHost('a.anydb.local')).toBe('*.anydb.local')
    expect(leaf_x509.checkHost('anydb.local')).toBe('anydb.local')
    expect(leaf_x509.checkHost('localhost')).toBe('localhost')
    expect(leaf_x509.checkIP('127.0.0.1')).toBe('127.0.0.1')
    expect(leaf_x509.checkIP('::1')).toBe('::1')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('initRun copies template, auto-runs install, supports --no-install, and never overwrites', async () => {
  const dir = tmpMake(),
    skip_dir = tmpMake(),
    real_tpl = tmpMake(),
    real_dir = tmpMake(),
    install_li = []
  try {
    const created = await initRun(dir, true, undefined, (cwd) => {
      install_li.push(cwd)
    })
    expect(created.length).toBeGreaterThan(5)
    expect(install_li).toEqual([dir])
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    expect(pkg.name).toBe('')
    expect(pkg.dependencies['@anydb.run/mod']).toBeDefined()
    expect(Object.keys(pkg.scripts)).toEqual(['prepare'])
    expect(existsSync(join(dir, '.gitignore'))).toBe(true)
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('/conf/')
    expect(existsSync(join(dir, 'mod.js'))).toBe(true)
    expect(readFileSync(join(dir, 'mod.js'), 'utf8')).toContain(
      "import device from '@anydb.run/mod/device'"
    )
    expect(existsSync(join(dir, '.oxfmtrc.json'))).toBe(true)
    expect(existsSync(join(dir, 'bunfig.toml'))).toBe(false)
    expect(existsSync(join(dir, 'knip.config.js'))).toBe(true)
    expect(existsSync(join(dir, 'conf.example.js'))).toBe(false)
    expect(existsSync(join(dir, 'README.md'))).toBe(true)
    expect(existsSync(join(dir, 'conf/docker/env'))).toBe(true)
    expect(existsSync(join(dir, 'conf/dev.js'))).toBe(true)
    expect(existsSync(join(dir, 'conf/cloudflare.js'))).toBe(true)
    expect(existsSync(join(dir, 'conf/anydb.js'))).toBe(true)
    expect(lstatSync(join(dir, 'docker/.env')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(dir, 'docker/.env'))).toBe('../conf/docker/env')
    expect(statSync(join(dir, 'conf/docker/env')).mode & 0o777).toBe(0o600)
    expect(statSync(join(dir, 'conf/dev.js')).mode & 0o777).toBe(0o600)
    const env_text = readFileSync(join(dir, 'docker/.env'), 'utf8'),
      env_map = Object.fromEntries(
        env_text
          .trim()
          .split('\n')
          .map((line) => {
            const idx = line.indexOf('=')
            return [line.slice(0, idx), line.slice(idx + 1)]
          })
      ),
      dev_conf = await import(pathToFileURL(join(dir, 'conf/dev.js')).href)
    expect(dev_conf.POSTGRES_PASSWORD).toBe(env_map.POSTGRES_PASSWORD)
    expect(dev_conf.RUSTFS_ACCESS_KEY).toBe(env_map.RUSTFS_ACCESS_KEY)
    expect(dev_conf.RUSTFS_SECRET_KEY).toBe(env_map.RUSTFS_SECRET_KEY)
    expect(dev_conf.S3_ACCESS_KEY).toBe(env_map.RUSTFS_ACCESS_KEY)
    expect(dev_conf.S3_SECRET_KEY).toBe(env_map.RUSTFS_SECRET_KEY)
    expect(dev_conf.PG_URL).toContain(env_map.POSTGRES_PASSWORD)
    expect(existsSync(join(dir, 'docker/compose.yaml'))).toBe(true)
    expect(existsSync(join(dir, 'worker.js'))).toBe(true)
    expect(existsSync(join(dir, 'dev.js'))).toBe(true)
    expect(existsSync(join(dir, 'sh/dev.js'))).toBe(false)
    expect(existsSync(join(dir, 'sh/lib/dir/ROOT.js'))).toBe(true)
    expect(existsSync(join(dir, 'sh/deploy.js'))).toBe(false)
    expect(existsSync(join(dir, 'sh/deploy/cloudflare.js'))).toBe(true)
    expect(existsSync(join(dir, 'sh/deploy/anydb.js'))).toBe(true)
    expect(statSync(join(dir, 'sh/lib/dir/ROOT.js')).mode & 0o111).toBe(0)
    expect(statSync(join(dir, 'dev.js')).mode & 0o111).toBeGreaterThan(0)
    expect(statSync(join(dir, 'sh/hook.js')).mode & 0o111).toBeGreaterThan(0)
    expect(statSync(join(dir, 'sh/deploy/cloudflare.js')).mode & 0o111).toBeGreaterThan(0)
    expect(statSync(join(dir, 'sh/deploy/anydb.js')).mode & 0o111).toBeGreaterThan(0)
    expect(statSync(join(dir, 'docker/up.sh')).mode & 0o111).toBeGreaterThan(0)

    await initRun(skip_dir, false, undefined, (cwd) => {
      install_li.push(cwd)
    })
    expect(install_li).toEqual([dir])
    const skip_dev = await import(pathToFileURL(join(skip_dir, 'conf/dev.js')).href)
    expect(skip_dev.POSTGRES_PASSWORD).not.toBe(dev_conf.POSTGRES_PASSWORD)

    await expect(initRun(dir, false)).rejects.toThrow(/not empty/i)

    writeFileSync(join(dir, 'package.json'), '{"name":"keep-me"}')
    const again = tplCopy(resolve(import.meta.dirname, '../tpl'), dir)
    expect(again.length).toBe(0)
    expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe('{"name":"keep-me"}')

    writeFileSync(
      join(real_tpl, 'package.json'),
      JSON.stringify({ name: 'real-init-test', private: true, type: 'module' })
    )
    await initRun(real_dir, true, real_tpl)
    expect(existsSync(join(real_dir, 'package.json'))).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(skip_dir, { recursive: true, force: true })
    rmSync(real_tpl, { recursive: true, force: true })
    rmSync(real_dir, { recursive: true, force: true })
  }
})

test('confEnvLoad supports explicit --conf path and env name while keeping env overrides', async () => {
  const dir = tmpMake()
  try {
    const conf_dir = join(dir, 'conf')
    spawnSync('mkdir', ['-p', conf_dir])
    writeFileSync(
      join(conf_dir, 'dev.js'),
      "export const PG_URL = 'postgresql://dev', FOO = 'from_dev'\n"
    )
    writeFileSync(
      join(conf_dir, 'cloudflare.js'),
      "export const PG_URL = 'postgresql://cf', CF_ONLY = 'yes'\n"
    )
    writeFileSync(
      join(conf_dir, 'anydb.js'),
      "export const PG_URL = 'postgresql://anydb', ANYDB_ONLY = 'yes'\n"
    )
    writeFileSync(
      join(conf_dir, 'custom.js'),
      "export const PG_URL = 'postgresql://custom', CUSTOM = 'ok'\n"
    )
    const dev = await confEnvLoad(dir, 'dev', {
        PG_URL: 'postgresql://override'
      }),
      cf = await confEnvLoad(dir, 'cloudflare', {}),
      anydb = await confEnvLoad(dir, 'anydb', {}),
      custom = await confEnvLoad(dir, './conf/custom.js', {})
    expect(dev.PG_URL).toBe('postgresql://override')
    expect(dev.FOO).toBe('from_dev')
    expect(dev.CF_ONLY).toBeUndefined()
    expect(cf.PG_URL).toBe('postgresql://cf')
    expect(cf.CF_ONLY).toBe('yes')
    expect(anydb.PG_URL).toBe('postgresql://anydb')
    expect(anydb.ANYDB_ONLY).toBe('yes')
    expect(custom.PG_URL).toBe('postgresql://custom')
    expect(custom.CUSTOM).toBe('ok')
    await expect(confEnvLoad(dir, './conf/missing.js', {})).rejects.toThrow(/not found/i)
    await expect(confEnvLoad(dir, '../bad', {})).rejects.toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('anydb-srv yargs --help exposes subcommands, init --install, and direct sslops script imports', () => {
  const root_help = spawnSync('node', [BIN_PATH, '--help'], {
      encoding: 'utf8'
    }),
    init_help = spawnSync('node', [BIN_PATH, 'init', '--help'], {
      encoding: 'utf8'
    }),
    dev_help = spawnSync('node', [BIN_PATH, 'dev', '--help'], {
      encoding: 'utf8'
    }),
    deploy_help = spawnSync('node', [BIN_PATH, 'deploy', '--help'], {
      encoding: 'utf8'
    }),
    cert_help = spawnSync('node', [BIN_PATH, 'cert', '--help'], {
      encoding: 'utf8'
    }),
    sslops_gen_node = spawnSync('node', [join(SSLOPS_DIR, 'sh/gen.js'), '--help'], {
      encoding: 'utf8'
    }),
    sslops_gen_bun = spawnSync('bun', [join(SSLOPS_DIR, 'sh/gen.js'), '--help'], {
      encoding: 'utf8'
    })
  expect(root_help.status).toBe(0)
  for (const name of [
    'init',
    'gen',
    'migrate',
    'dev',
    'build',
    'deploy',
    'cert',
    'host',
    'check',
    'hook'
  ])
    expect(root_help.stdout).toContain(name)
  expect(init_help.status).toBe(0)
  expect(init_help.stdout).toContain('--install')
  expect(dev_help.status).toBe(0)
  expect(dev_help.stdout).toContain('--watch')
  expect(dev_help.stdout).toContain('--https')
  expect(dev_help.stdout).toContain('--conf')
  expect(deploy_help.status).toBe(0)
  expect(deploy_help.stdout).toContain('--conf')
  expect(cert_help.status).toBe(0)
  for (const name of ['install', 'init', 'trust', 'untrust', 'uninstall', 'status', '--force'])
    expect(cert_help.stdout).toContain(name)
  expect(sslops_gen_node.status).toBe(0)
  expect(sslops_gen_bun.status).toBe(0)
})

test('sslops and template docker compose configs use online anydb/pg image with no build section', () => {
  for (const file of [SSLOPS_COMPOSE, TPL_COMPOSE]) {
    const raw = readFileSync(file, 'utf8')
    expect(raw).toContain('anydb/pg:latest')
    expect(raw).not.toContain('\n    build:')
    const check = spawnSync('docker', ['compose', '-f', file, 'config', '-q'], {
      env: {
        ...process.env,
        POSTGRES_PASSWORD: 'test',
        RUSTFS_ACCESS_KEY: 'ak',
        RUSTFS_SECRET_KEY: 'sk'
      },
      encoding: 'utf8'
    })
    expect(check.status).toBe(0)
  }
})

test('devRun auto-provisions local CA certificates when HTTPS is enabled on empty cert_dir', async () => {
  const dir = tmpMake(),
    cert_dir = join(dir, 'cert')
  try {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'https-dev-test', type: 'module' })
    )
    writeFileSync(join(dir, 'mod.js'), "export const SCHEMA = 'site', SELF = []\n")
    writeFileSync(
      join(dir, 'worker.js'),
      "export default { fetch: () => new Response('https-ok', { status: 200 }) }\n"
    )
    await using dev = await devRun(dir, [
      [DEV_OPT_PORT, 0],
      [DEV_OPT_HTTPS, true],
      [DEV_OPT_CERT_DIR, cert_dir]
    ])
    const [url] = dev
    expect(url.protocol).toBe('https:')
    expect(existsSync(join(cert_dir, 'ca.crt'))).toBe(true)
    const res = await fetch(url.href, {
      tls: { ca: readFileSync(join(cert_dir, 'ca.crt'), 'utf8'), rejectUnauthorized: true }
    })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('https-ok')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('mailTestToLoad loads conf/mailTestTo.js array, allows missing file, and rejects non-array export', async () => {
  const dir = tmpMake()
  try {
    const missing_env = {}
    await mailTestToLoad(dir, missing_env)
    expect(missing_env.MAIL_TEST_TO).toBeUndefined()

    const conf_dir = join(dir, 'conf')
    spawnSync('mkdir', ['-p', conf_dir])
    writeFileSync(
      join(conf_dir, 'mailTestTo.js'),
      "export default [' a@example.test ', '', 'b@example.test']\n"
    )
    const env_obj = {}
    await mailTestToLoad(dir, env_obj)
    expect(env_obj.MAIL_TEST_TO).toBe('a@example.test,b@example.test')

    const explicit = { MAIL_TEST_TO: 'override@example.test' }
    await mailTestToLoad(dir, explicit)
    expect(explicit.MAIL_TEST_TO).toBe('override@example.test')

    writeFileSync(join(conf_dir, 'mailTestTo.js'), "export default 'bad@example.test'\n")
    await expect(mailTestToLoad(dir, {})).rejects.toThrow(/array/i)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('deploySecretLi forwards MAIL_TEST_TO, SSLOPS_MASTER_KEY, and ANYDB_MASTER_KEY when configured', () => {
  expect(deploySecretLi({})).toEqual([])
  expect(
    deploySecretLi({
      MAIL_TEST_TO: 'ops@example.test',
      SSLOPS_MASTER_KEY: 'ssl-master',
      ANYDB_MASTER_KEY: 'anydb-master',
      UNRELATED: 'ignored'
    })
  ).toEqual([
    ['MAIL_TEST_TO', 'ops@example.test'],
    ['SSLOPS_MASTER_KEY', 'ssl-master'],
    ['ANYDB_MASTER_KEY', 'anydb-master']
  ])
})

test('deployTargetRun resolves default exports of deploy-cloudflare and deploy-anydb and dispatches both targets', async () => {
  const cf_mod = await import('@anydb.run/deploy-cloudflare'),
    anydb_mod = await import('@anydb.run/deploy-anydb')
  expect(typeof cf_mod.default).toBe('function')
  expect(cf_mod.deployCf).toBeUndefined()
  expect(typeof anydb_mod.default).toBe('function')
  expect(anydb_mod.deployAnydb).toBeUndefined()

  const dir = tmpMake()
  try {
    writeFileSync(join(dir, 'worker.js'), 'export default { fetch: () => new Response("ok") }\n')
    const prod_evt_path = join(dir, 'evt_id.prod.js')
    writeFileSync(prod_evt_path, 'export const EVT_TEST = 1\n')

    const cf_calls = [],
      cf_res = await deployTargetRun(
        'cloudflare',
        dir,
        'demo-cf',
        'https://api.example.com',
        'postgresql://u:p@db.example.com:5432/app?sslmode=require',
        { CLOUDFLARE_ACCOUNT_ID: 'acc-1', CLOUDFLARE_API_TOKEN: 'tok-1' },
        async (url, init = {}) => {
          const path = new URL(url).pathname + new URL(url).search,
            method = init.method ?? 'GET'
          cf_calls.push([method, path])
          if (path.endsWith('/settings'))
            return new Response(JSON.stringify({ success: true, result: { bindings: [] } }), {
              status: 200
            })
          if (path.includes('/hyperdrive/configs?'))
            return new Response(
              JSON.stringify({ success: true, result: [], result_info: { total_count: 0 } }),
              { status: 200 }
            )
          if (path.endsWith('/hyperdrive/configs') && method === 'POST')
            return new Response(JSON.stringify({ success: true, result: { id: 'hd-77' } }), {
              status: 200
            })
          return new Response(JSON.stringify({ success: true, result: {} }), { status: 200 })
        },
        prod_evt_path,
        [['MAIL_TEST_TO', 'ops@example.test']]
      )
    expect(cf_res).toEqual(['demo-cf', prod_evt_path, ['demo-cf', 'hd-77']])
    expect(cf_calls.some(([m, p]) => m === 'PUT' && p.endsWith('/workers/scripts/demo-cf'))).toBe(
      true
    )

    const anydb_calls = [],
      anydb_res = await deployTargetRun(
        'anydb',
        dir,
        'demo-anydb',
        'https://api.example.com',
        '',
        {
          ANYDB_URL: 'http://127.0.0.1:8080',
          ANYDB_DEPLOY_TOKEN: 'tok-anydb',
          ANYDB_TENANT_ID: '1',
          ANYDB_DB_NAME: 'main'
        },
        async (url, init = {}) => {
          const path = new URL(url).pathname,
            method = init.method ?? 'GET'
          anydb_calls.push([method, path])
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        },
        prod_evt_path,
        [['ANYDB_MASTER_KEY', 'master-1']]
      )
    expect(anydb_res).toEqual(['demo-anydb', prod_evt_path, ['demo-anydb', '1', 'main']])
    expect(anydb_calls).toEqual([
      ['POST', '/api/v1/worker/deploy'],
      ['POST', '/api/v1/worker/secret']
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
