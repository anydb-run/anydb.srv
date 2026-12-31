// Wrangler-free Cloudflare Workers deployment via Hyperdrive sync and script upload.
import buildRun, { BUILD_BYTES, BUILD_OPT_PROD_EVT, BUILD_OPT_SRV_API } from '@anydb.run/build'
import {
  PG_CACHE,
  PG_DATABASE,
  PG_HOST,
  PG_PASSWORD,
  PG_PORT,
  PG_USER,
  pgUrlParse
} from './pgUrl.js'

const cfClient = (account_id, api_token, request = fetch) => {
    const base = 'https://api.cloudflare.com/client/v4/accounts/' + encodeURIComponent(account_id)
    return async (path, method = 'GET', body) => {
      const headers = { authorization: 'Bearer ' + api_token }
      if (typeof body === 'string') headers['content-type'] = 'application/json'
      const response = await request(base + path, {
          method,
          redirect: 'error',
          headers,
          body
        }),
        data = await response.json()
      if (!response.ok || !data?.success) {
        if (response.status === 404 && method === 'GET') return null
        throw Error('Cloudflare API failed ' + response.status + ' ' + path)
      }
      return data
    }
  },
  hyperdriveList = async (call) => {
    const list = []
    for (let page = 1; ; ++page) {
      const data = await call('/hyperdrive/configs?page=' + page + '&per_page=100'),
        result = data?.result ?? []
      list.push(...result)
      const total = data?.result_info?.total_count
      if (!result.length || (total !== undefined && list.length >= total)) return list
    }
  },
  hyperdriveSync = async (call, name, binding, pg_tuple) => {
    const config_name = 'anydb-srv-' + name,
      origin = {
        scheme: 'postgres',
        host: pg_tuple[PG_HOST],
        port: pg_tuple[PG_PORT],
        database: pg_tuple[PG_DATABASE],
        user: pg_tuple[PG_USER],
        password: pg_tuple[PG_PASSWORD]
      },
      body = JSON.stringify({
        name: config_name,
        origin,
        caching: { disabled: !pg_tuple[PG_CACHE] }
      })
    if (binding?.id) {
      await call('/hyperdrive/configs/' + binding.id, 'PATCH', body)
      return binding.id
    }
    const existing = (await hyperdriveList(call)).find((item) => item.name === config_name)
    if (existing) {
      await call('/hyperdrive/configs/' + existing.id, 'PATCH', body)
      return existing.id
    }
    const { result } = await call('/hyperdrive/configs', 'POST', body)
    return result.id
  },
  workerForm = (worker_blob, binding_li, hd_id, srv_api, secret_li = []) => {
    const form = new FormData(),
      entry = 'worker.js',
      override_set = new Set(['PG', 'SRV_API', ...secret_li.map(([k]) => k)]),
      bindings = binding_li
        .filter(({ name }) => !override_set.has(name))
        .map(({ name }) => ({ type: 'inherit', name }))
    bindings.push(
      { type: 'hyperdrive', name: 'PG', id: hd_id },
      { type: 'plain_text', name: 'SRV_API', text: srv_api }
    )
    for (const [k, v] of secret_li) {
      if (k && v !== undefined) bindings.push({ type: 'secret_text', name: k, text: String(v) })
    }
    form.set(
      'metadata',
      JSON.stringify({
        main_module: entry,
        compatibility_date: '2026-01-01',
        bindings
      })
    )
    form.set(entry, new Blob([worker_blob], { type: 'application/javascript+module' }), entry)
    return form
  },
  CF_DEF = [null, fetch, '', null, []]

export const CF_OPT_ENV = 0,
  CF_OPT_REQUEST = 1,
  CF_OPT_PROD_EVT = 2,
  CF_OPT_WORKER_BLOB = 3,
  CF_OPT_SECRET_LI = 4

export default async (dir, name, srv_api, pg_url, opt_li = []) => {
  let cfg = CF_DEF
  if (opt_li?.length) {
    cfg = CF_DEF.slice()
    for (const [k, v] of opt_li) cfg[k] = v
  }
  const [raw_env, request, prod_evt_path, pre_blob, raw_secret_li] = cfg,
    secret_li = Array.isArray(raw_secret_li) ? raw_secret_li : [],
    env_obj = raw_env ?? process.env,
    required = (key) => {
      const value = env_obj?.[key]?.trim()
      if (!value) throw Error('Missing ' + key)
      return value
    },
    pg_tuple = pgUrlParse(pg_url, env_obj?.PG_CACHE === '1'),
    call = cfClient(required('CLOUDFLARE_ACCOUNT_ID'), required('CLOUDFLARE_API_TOKEN'), request),
    build_opt_li = []
  if (prod_evt_path) build_opt_li.push([BUILD_OPT_PROD_EVT, prod_evt_path])
  if (srv_api) build_opt_li.push([BUILD_OPT_SRV_API, srv_api])
  const worker_blob =
      pre_blob ?? (await buildRun(dir, false, undefined, build_opt_li))[BUILD_BYTES],
    path = '/workers/scripts/' + name,
    settings = await call(path + '/settings'),
    binding_li = settings?.result?.bindings ?? [],
    binding = binding_li.find((item) => item.name === 'PG')
  if (binding && binding.type !== 'hyperdrive')
    throw Error('PG is already bound to a non-hyperdrive resource')
  if (binding_li.some((item) => item.name === 'SRV_API' && item.type !== 'plain_text'))
    throw Error('SRV_API is already bound to a non-plain_text resource')
  const hd_id = await hyperdriveSync(call, name, binding, pg_tuple)
  await call(path, 'PUT', workerForm(worker_blob, binding_li, hd_id, srv_api, secret_li))
  return [name, hd_id]
}
