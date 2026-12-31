// AnyDB Worker & Trigger control-plane HTTP client reusing @anydb.run/deploy-anydb/client.
import {
  anydbBaseUrlAssert,
  bundlePayloadMake,
  deployPost,
  mergeBundleOpt,
  triggerErrorList,
  triggerErrorReplay,
  triggerRuleDelete,
  triggerRuleList,
  triggerRuleSave,
  triggerTestEmit
} from '@anydb.run/deploy-anydb/client'

const ctrlCfgResolve = (env) => {
  const raw_url = String(env?.ANYDB_URL ?? '').trim(),
    token = String(env?.ANYDB_TENANT_TOKEN || env?.ANYDB_DEPLOY_TOKEN || '').trim(),
    tenant_id = String(env?.ANYDB_TENANT_ID ?? '').trim(),
    db_name = String(env?.ANYDB_DB_NAME || 'main').trim(),
    request = env?.SSLOPS_CTRL_FETCH ?? fetch
  if (!raw_url) throw Error('Missing ANYDB_URL')
  if (!token) throw Error('Missing ANYDB_TENANT_TOKEN')
  if (!tenant_id) throw Error('Missing ANYDB_TENANT_ID')
  return [anydbBaseUrlAssert(raw_url), token, tenant_id, db_name, request]
}

export const ctrlCfgTry = (env) => {
    if (
      !env?.ANYDB_URL ||
      !(env?.ANYDB_TENANT_TOKEN || env?.ANYDB_DEPLOY_TOKEN) ||
      !env?.ANYDB_TENANT_ID
    )
      return null
    return ctrlCfgResolve(env)
  },
  ctrlWorkerDeploy = async (
    env,
    worker_name,
    worker_js,
    secret_li = [],
    trigger_li = [],
    bundle_opt = [],
    read_only = false
  ) => {
    const [base_url, token, tenant_id, db_name, request] = ctrlCfgResolve(env),
      merged_opt = mergeBundleOpt(bundle_opt, secret_li),
      body = bundlePayloadMake(tenant_id, db_name, worker_name, read_only, worker_js, merged_opt)
    return deployPost(
      request,
      base_url,
      token,
      tenant_id,
      db_name,
      worker_name,
      body,
      secret_li,
      trigger_li
    )
  },
  ctrlTriggerRuleList = async (env, worker_name = '') => {
    const [base_url, token, , , request] = ctrlCfgResolve(env)
    return triggerRuleList(request, base_url, token, worker_name)
  },
  ctrlTriggerRuleSave = async (env, worker_name, rule_obj) => {
    const [base_url, token, tenant_id, , request] = ctrlCfgResolve(env)
    return triggerRuleSave(request, base_url, token, tenant_id, worker_name, rule_obj)
  },
  ctrlTriggerRuleDelete = async (env, rule_id) => {
    const [base_url, token, tenant_id, , request] = ctrlCfgResolve(env)
    return triggerRuleDelete(request, base_url, token, tenant_id, rule_id)
  },
  ctrlTriggerErrorList = async (env, worker_name = '', limit = 50) => {
    const [base_url, token, , , request] = ctrlCfgResolve(env)
    return triggerErrorList(request, base_url, token, worker_name, limit)
  },
  ctrlTriggerTestEmit = async (env, event_obj) => {
    const [base_url, token, tenant_id, , request] = ctrlCfgResolve(env)
    return triggerTestEmit(request, base_url, token, tenant_id, event_obj)
  },
  ctrlTriggerErrorReplay = async (env, error_id) => {
    const [base_url, token, tenant_id, , request] = ctrlCfgResolve(env)
    return triggerErrorReplay(request, base_url, token, tenant_id, error_id)
  }
