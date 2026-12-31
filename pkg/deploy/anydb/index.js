// AnyDB Worker deployment via /api/v1/worker/deploy, /api/v1/worker/secret, and /api/v1/trigger/rule.
import bundleMake from './bundle.js'
import { anydbBaseUrlAssert, deployPost, mergeBundleOpt } from './client.js'

export {
  ANYDB_OPT_BODY,
  ANYDB_OPT_BUNDLE_OPT,
  ANYDB_OPT_ENV,
  ANYDB_OPT_PROD_EVT,
  ANYDB_OPT_READ_ONLY,
  ANYDB_OPT_REQUEST,
  ANYDB_OPT_SECRET_LI,
  ANYDB_OPT_TOKEN,
  ANYDB_OPT_TRIGGER_LI,
  RULE_BASE_BACKOFF_MS,
  RULE_ENABLED,
  RULE_ENGINE_MASK,
  RULE_EVENT_MASK,
  RULE_IS_ALERT,
  RULE_MAX_ATTEMPTS,
  RULE_MAX_DEPTH,
  RULE_SCOPE,
  RULE_SOURCE_PREFIX,
  RULE_TARGET_PATH,
  RULE_TIMEOUT_MS
} from './client.js'

const ANYDB_DEF = [null, fetch, '', undefined, '', '', [], [], []]

export default async (dir, name, srv_api, opt_li = []) => {
  let cfg = ANYDB_DEF
  if (opt_li?.length) {
    cfg = ANYDB_DEF.slice()
    for (const [k, v] of opt_li) cfg[k] = v
  }
  const [
      raw_env,
      request,
      prod_evt_path,
      raw_ro,
      pre_body,
      opt_token,
      secret_li,
      trigger_li,
      raw_bundle_opt
    ] = cfg,
    env_obj = raw_env ?? process.env,
    read_only = Boolean(raw_ro ?? env_obj?.ANYDB_READ_ONLY === '1'),
    required = (key) => {
      const value = env_obj?.[key]?.trim()
      if (!value) throw Error('Missing ' + key)
      return value
    },
    base_url = anydbBaseUrlAssert(required('ANYDB_URL')),
    token =
      String(opt_token ?? '').trim() ||
      env_obj?.ANYDB_DEPLOY_TOKEN?.trim() ||
      env_obj?.ANYDB_TENANT_TOKEN?.trim() ||
      '',
    tenant_id = required('ANYDB_TENANT_ID'),
    db_name = required('ANYDB_DB_NAME')
  if (!token) throw Error('Missing ANYDB_DEPLOY_TOKEN')
  const bundle_opt = mergeBundleOpt(raw_bundle_opt ?? [], secret_li ?? []),
    body =
      pre_body ||
      (await bundleMake(
        dir,
        tenant_id,
        db_name,
        name,
        read_only,
        prod_evt_path,
        srv_api,
        bundle_opt
      ))
  return deployPost(request, base_url, token, tenant_id, db_name, name, body, secret_li, trigger_li)
}
