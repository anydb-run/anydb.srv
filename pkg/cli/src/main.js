// Unified yargs CLI dispatching each subcommand via lazy dynamic import.
import { resolve } from 'node:path'
import yargs from 'yargs'
import { hideBin } from 'yargs/helpers'

const dirOpt = (y) =>
    y.option('dir', {
      type: 'string',
      default: '.',
      describe: 'Application directory'
    }),
  confOpt = (y, fallback = 'dev') =>
    y.option('conf', {
      alias: ['c', 'env'],
      type: 'string',
      default: fallback,
      describe: 'Config file path or env name under conf/<env>.js'
    })

export default async (argv = hideBin(process.argv)) =>
  yargs(argv)
    .scriptName('anydb-srv')
    .command(
      'init [dir]',
      'Scaffold a new srv project into an empty directory',
      (y) =>
        y
          .positional('dir', {
            type: 'string',
            default: '.',
            describe: 'Empty target directory'
          })
          .option('install', {
            type: 'boolean',
            default: true,
            describe: 'Run bun i after scaffolding (use --no-install to skip)'
          }),
      async ({ dir, install }) => {
        const { default: initRun } = await import('./cmd/init.js'),
          created_li = await initRun(resolve(dir), install)
        console.log(created_li.join('\n'))
      }
    )
    .command(
      'gen',
      'Generate schema-qualified modules, static router, and dev event IDs',
      dirOpt,
      async ({ dir }) => {
        const { default: genRun } = await import('./cmd/gen.js'),
          [, mod_li, evt_li] = await genRun(resolve(dir))
        console.log('generated', mod_li.length, 'mods,', evt_li.length, 'events')
      }
    )
    .command(
      'migrate',
      'Sync base schema and upgrade tenant schemas according to site_mod',
      (y) =>
        confOpt(dirOpt(y))
          .option('base-only', {
            alias: 'base',
            type: 'boolean',
            default: false,
            describe: 'Only migrate base_schema'
          })
          .option('tenants', {
            type: 'boolean',
            default: false,
            describe: 'Only upgrade tenant schemas'
          })
          .option('schema', {
            type: 'string',
            default: '',
            describe: 'Limit tenant upgrade to a single schema'
          })
          .option('concurrency', {
            type: 'number',
            default: 8,
            describe: 'Concurrent tenant upgrade workers'
          }),
      async ({ dir, conf, baseOnly, tenants, schema, concurrency }) => {
        const {
            MIG_OPT_BASE_ONLY,
            MIG_OPT_CONCURRENCY,
            MIG_OPT_ENV,
            MIG_OPT_SCHEMA,
            MIG_OPT_TENANTS_ONLY,
            default: migrateRun
          } = await import('./cmd/migrate.js'),
          opt_li = [
            [MIG_OPT_CONCURRENCY, concurrency],
            [MIG_OPT_ENV, conf]
          ]
        if (baseOnly) opt_li.push([MIG_OPT_BASE_ONLY, true])
        if (tenants) opt_li.push([MIG_OPT_TENANTS_ONLY, true])
        if (schema) opt_li.push([MIG_OPT_SCHEMA, schema])
        console.log(JSON.stringify(await migrateRun(resolve(dir), opt_li)))
      }
    )
    .command(
      'dev',
      'Start local dev server (loads conf/<env>.js or --conf path)',
      (y) =>
        confOpt(dirOpt(y))
          .option('host', {
            type: 'string',
            default: '127.0.0.1',
            describe: 'Listen hostname'
          })
          .option('port', {
            type: 'number',
            default: 8787,
            describe: 'Listen port'
          })
          .option('https', {
            type: 'boolean',
            default: false,
            describe: 'Serve HTTPS using local CA certificates'
          })
          .option('cert-dir', {
            type: 'string',
            default: '',
            describe: 'Custom certificate directory'
          })
          .option('watch', {
            type: 'boolean',
            default: false,
            describe: 'Watch JS/SQL files and restart on change'
          }),
      async ({ dir, conf, host, port, https, certDir, watch }) => {
        const {
            DEV_OPT_CERT_DIR,
            DEV_OPT_ENV,
            DEV_OPT_HOST,
            DEV_OPT_HTTPS,
            DEV_OPT_PORT,
            DEV_OPT_WATCH,
            default: devRun
          } = await import('./cmd/dev.js'),
          opt_li = [
            [DEV_OPT_HOST, host],
            [DEV_OPT_PORT, port],
            [DEV_OPT_HTTPS, https],
            [DEV_OPT_WATCH, watch],
            [DEV_OPT_ENV, conf]
          ]
        if (certDir) opt_li.push([DEV_OPT_CERT_DIR, certDir])
        await devRun(resolve(dir), opt_li)
      }
    )
    .command(
      'build',
      'Bundle Worker targets for AnyDB Worker and Cloudflare Workers',
      (y) =>
        dirOpt(y)
          .option('target', {
            type: 'string',
            choices: ['anydb', 'cf', 'cloudflare', 'both'],
            default: 'both',
            describe: 'Build target platform'
          })
          .option('prod-evt', {
            type: 'string',
            default: '',
            describe: 'Path to static evt_id.prod.js'
          })
          .option('api', {
            type: 'string',
            default: '',
            describe: 'Public SRV_API origin for native bundle'
          }),
      async ({ dir, target, prodEvt, api }) => {
        const {
            BUILD_OPT_PROD_EVT,
            BUILD_OPT_SRV_API,
            buildDefaultOut,
            default: buildRun
          } = await import('@anydb.run/build'),
          abs_dir = resolve(dir),
          opt_li = [],
          srv_api = api || process.env.SRV_API || ''
        if (prodEvt) opt_li.push([BUILD_OPT_PROD_EVT, prodEvt])
        if (srv_api) opt_li.push([BUILD_OPT_SRV_API, srv_api])
        const targets =
          target === 'anydb'
            ? [true]
            : target === 'cf' || target === 'cloudflare'
              ? [false]
              : [true, false]
        for (const native of targets) {
          const outdir = buildDefaultOut(abs_dir, native),
            [out_path, size] = await buildRun(abs_dir, native, outdir, opt_li)
          console.log(out_path, size)
        }
      }
    )
    .command(
      'deploy <target>',
      'Run five-step Wrangler-free deploy pipeline (cloudflare or anydb)',
      (y) =>
        confOpt(dirOpt(y), '')
          .positional('target', {
            type: 'string',
            choices: ['cloudflare', 'cf', 'anydb'],
            demandOption: true
          })
          .option('base-only', {
            type: 'boolean',
            default: false,
            describe: 'Only migrate base_schema before building'
          }),
      async ({ dir, conf, target, baseOnly }) => {
        const {
            DEPLOY_OPT_BASE_ONLY,
            DEPLOY_OPT_ENV_NAME,
            default: deployRun
          } = await import('./cmd/deploy.js'),
          norm_target = target === 'cf' ? 'cloudflare' : target,
          opt_li = []
        if (baseOnly) opt_li.push([DEPLOY_OPT_BASE_ONLY, true])
        if (conf) opt_li.push([DEPLOY_OPT_ENV_NAME, conf])
        const res = await deployRun(resolve(dir), norm_target, opt_li)
        console.log(res[0], res[1])
      }
    )
    .command(
      'cert <action> [domains..]',
      'Manage local dev CA, SAN certificates, and OS trust store',
      (y) =>
        y
          .positional('action', {
            type: 'string',
            choices: ['install', 'init', 'trust', 'untrust', 'uninstall', 'status'],
            demandOption: true
          })
          .positional('domains', {
            type: 'string',
            array: true,
            default: []
          })
          .option('cert-dir', {
            type: 'string',
            default: '',
            describe: 'Certificate directory'
          })
          .option('force', {
            type: 'boolean',
            default: false,
            describe: 'Force regenerate CA and leaf certificates'
          }),
      async ({ action, domains, certDir, force }) => {
        const [{ certDirDefault }, { default: certCmd }] = await Promise.all([
            import('@anydb.run/cert/path'),
            import('./cmd/cert.js')
          ]),
          res = await certCmd(action, certDir || certDirDefault(), domains, force)
        console.log(Array.isArray(res) ? res.join('\n') : res)
      }
    )
    .command(
      'host <action> [domains..]',
      'Manage /etc/hosts marker block for local multi-site domains',
      (y) =>
        confOpt(dirOpt(y))
          .positional('action', {
            type: 'string',
            choices: ['add', 'rm', 'sync', 'clean'],
            demandOption: true
          })
          .positional('domains', {
            type: 'string',
            array: true,
            default: []
          })
          .option('base', {
            type: 'string',
            default: 'site',
            describe: 'Base schema name for host sync'
          }),
      async ({ action, dir, conf, base, domains }) => {
        const { default: hostCmd } = await import('./cmd/host.js'),
          res = await hostCmd(action, resolve(dir), base, domains, conf)
        console.log(res.join('\n'))
      }
    )
    .command(
      'check',
      'Run oxlint, oxfmt, and knip checks',
      (y) =>
        dirOpt(y).option('fix', {
          type: 'boolean',
          default: false,
          describe: 'Auto-fix lint and formatting issues'
        }),
      async ({ dir, fix }) => {
        const { default: checkRun } = await import('@anydb.run/hook/check'),
          code = checkRun(resolve(dir), fix, false)
        if (code) process.exit(code)
      }
    )
    .command(
      'hook <action>',
      'Install or run git pre-commit hooks (oxlint --fix, oxfmt, knip)',
      (y) =>
        dirOpt(y).positional('action', {
          type: 'string',
          choices: ['install', 'pre-commit'],
          demandOption: true
        }),
      async ({ action, dir }) => {
        const { default: hookCmd } = await import('@anydb.run/hook'),
          code = await hookCmd(action, resolve(dir))
        if (code) process.exit(code)
      }
    )
    .demandCommand(1, 'Please specify a subcommand')
    .strict()
    .help()
    .parseAsync()
