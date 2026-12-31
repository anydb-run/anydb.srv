// Dual-target Rolldown bundler with static evt_id.prod.js and embedded captcha WASM.
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { rolldown } from 'rolldown'

export const BUILD_OPT_ENTRY = 0,
  BUILD_OPT_PROD_EVT = 1,
  BUILD_OPT_SRV_API = 2,
  BUILD_PATH = 0,
  BUILD_SIZE = 1,
  BUILD_BYTES = 2

const BUILD_DEF = ['worker.js', '', ''],
  apiOrigin = (value) => {
    const url = URL.parse(value)
    if (
      !url ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    )
      throw Error('SRV_API must be an HTTPS origin without credentials or path')
    return url.origin
  },
  evtProdPlugin = (prod_evt_path) => ({
    name: 'anydb-static-evt-id',
    resolveId: (source) => (source.endsWith('evt_id.dev.js') ? resolve(prod_evt_path) : null)
  }),
  captchaWasmPlugin = () => ({
    name: 'anydb-embed-captcha-wasm',
    load: (id) => {
      if (!/captcha[\\/]src[\\/]wasmBytes\.js$/.test(id)) return null
      const wasm_path = resolve(id, '../../runtime/captcha.wasm'),
        b64 = readFileSync(wasm_path).toString('base64')
      return (
        'let cached\n' +
        'const B64 = ' +
        JSON.stringify(b64) +
        '\n' +
        'const wasmBytesLoad = async () => {\n' +
        '  if (!cached) cached = Uint8Array.fromBase64(B64)\n' +
        '  return cached\n' +
        '}\n' +
        'export default wasmBytesLoad\n'
      )
    }
  })

export const srvApiOrigin = apiOrigin,
  buildDefaultOut = (dir, native) => join(dir, native ? 'dist/anydb' : 'dist/cloudflare')

export default async (dir, native, outdir, opt_li = []) => {
  let cfg = BUILD_DEF
  if (opt_li?.length) {
    cfg = BUILD_DEF.slice()
    for (const [k, v] of opt_li) cfg[k] = v
  }
  const [entry_rel, prod_evt_path, srv_api] = cfg,
    entry_abs = resolve(dir, entry_rel),
    plugin_li = [captchaWasmPlugin()],
    out_abs = outdir ? resolve(dir, outdir) : ''
  if (prod_evt_path) plugin_li.push(evtProdPlugin(prod_evt_path))
  await using bundle = await rolldown({
    input: entry_abs,
    platform: 'browser',
    external: ['cloudflare:sockets'],
    resolve: {
      conditionNames: native
        ? ['anydb', 'workerd', 'import', 'default']
        : ['workerd', 'import', 'default']
    },
    transform: {
      define: {
        __SRV_API__: JSON.stringify(native && srv_api ? apiOrigin(srv_api) : '')
      }
    },
    plugins: plugin_li
  })
  const out_cfg = {
    format: 'esm',
    codeSplitting: false
  }
  if (out_abs) {
    const { output } = await bundle.write({
        ...out_cfg,
        dir: out_abs,
        entryFileNames: '[name].js'
      }),
      chunk = output[0],
      bytes = Buffer.from(chunk.code, 'utf8')
    return [join(out_abs, chunk.fileName), bytes.length, bytes]
  }
  const { output } = await bundle.generate(out_cfg),
    chunk = output[0],
    bytes = Buffer.from(chunk.code, 'utf8')
  return ['worker.js', bytes.length, bytes]
}
