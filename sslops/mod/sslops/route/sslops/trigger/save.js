import { evtRecord } from '@anydb.run/mod/evt/src/log.js'
import { ctrlTriggerRuleList, ctrlTriggerRuleSave } from '../../../src/ctrl.js'
import {
  ctrlItemWorkerName,
  triggerPrefixCertAssert,
  workerOwnedAssert,
  workerOwnedSet
} from '../../../src/tpl.js'

export default async (env, query, schema, uid, env_id, worker_name, rule) => {
  const clean_worker = await workerOwnedAssert(query, schema, uid, worker_name),
    source_prefix = await triggerPrefixCertAssert(
      query,
      schema,
      uid,
      rule?.source_prefix ?? 'sys/cert/'
    )
  let clean_rule_id = rule?.rule_id
  if (clean_rule_id != null) {
    const str_id = String(clean_rule_id).trim()
    if (!str_id) throw Error('Trigger rule not found or forbidden')
    const owned_set = await workerOwnedSet(query, schema, uid),
      rule_li = await ctrlTriggerRuleList(env, ''),
      existing = rule_li.find((r) => String(r?.rule_id ?? '').trim() === str_id)
    if (!existing || !owned_set.has(ctrlItemWorkerName(existing)))
      throw Error('Trigger rule not found or forbidden')
    clean_rule_id = existing.rule_id
  }
  const clean_rule = {
      ...rule,
      source_prefix,
      ...(clean_rule_id != null ? { rule_id: clean_rule_id } : {})
    },
    res = await ctrlTriggerRuleSave(env, clean_worker, clean_rule)
  await evtRecord(query, schema, 'sslops.trigger.rule_save', uid, env_id, {
    worker_name: clean_worker,
    source_prefix,
    target_path: String(clean_rule.target_path ?? '/deploy').trim() || '/deploy'
  })
  return res
}
