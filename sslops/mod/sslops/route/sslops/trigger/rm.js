import { evtRecord } from '@anydb.run/mod/evt/src/log.js'
import { ctrlTriggerRuleDelete, ctrlTriggerRuleList } from '../../../src/ctrl.js'
import { ctrlItemWorkerName, workerOwnedSet } from '../../../src/tpl.js'

export default async (env, query, schema, uid, env_id, rule_id) => {
  const clean_id = String(rule_id ?? '').trim()
  if (!clean_id) throw Error('Trigger rule not found or forbidden')
  const owned_set = await workerOwnedSet(query, schema, uid)
  if (!owned_set.size) throw Error('Trigger rule not found or forbidden')
  const rule_li = await ctrlTriggerRuleList(env, ''),
    hit = rule_li.find((r) => String(r?.rule_id ?? '').trim() === clean_id)
  if (!hit || !owned_set.has(ctrlItemWorkerName(hit)))
    throw Error('Trigger rule not found or forbidden')
  const target_id = typeof hit.rule_id === 'number' ? hit.rule_id : clean_id,
    res = await ctrlTriggerRuleDelete(env, target_id)
  await evtRecord(query, schema, 'sslops.trigger.rule_rm', uid, env_id, {
    rule_id: clean_id
  })
  return res
}
