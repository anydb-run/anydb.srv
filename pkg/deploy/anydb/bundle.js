// AnyDB Worker deploy.json bundle emitter keeping exact u64 tenant IDs via JSON.rawJSON.
import buildRun, { BUILD_OPT_PROD_EVT, BUILD_OPT_SRV_API } from '@anydb.run/build'
import { bundleOptParse, bundlePayloadMake } from './client.js'

export {
  BUNDLE_OPT_BUCKET_LI,
  BUNDLE_OPT_COMPAT_DATE,
  BUNDLE_OPT_COMPAT_FLAG_LI,
  BUNDLE_OPT_CRON_LI,
  BUNDLE_OPT_ENV_VAR_LI,
  BUNDLE_OPT_SECRET_KEY_LI
} from './client.js'

export default async (
  dir,
  tenant_id,
  db_name,
  name = 'srv-app',
  read_only = false,
  prod_evt_path = '',
  srv_api = '',
  opt_li = []
) => {
  bundleOptParse(opt_li)
  const build_opt_li = []
  if (prod_evt_path) build_opt_li.push([BUILD_OPT_PROD_EVT, prod_evt_path])
  if (srv_api) build_opt_li.push([BUILD_OPT_SRV_API, srv_api])
  const [, , bytes] = await buildRun(dir, true, undefined, build_opt_li)
  return bundlePayloadMake(tenant_id, db_name, name, read_only, bytes, opt_li)
}
