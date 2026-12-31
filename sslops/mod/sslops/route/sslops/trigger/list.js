import { ctrlTriggerRuleList } from '../../../src/ctrl.js'
import { ctrlItemWorkerName, workerOwnedAssert, workerOwnedSet } from '../../../src/tpl.js'

export default async (env, query, schema, uid, worker_name) => {
  const clean = String(worker_name ?? '').trim()
  if (clean) {
    await workerOwnedAssert(query, schema, uid, clean)
    const rule_li = await ctrlTriggerRuleList(env, clean)
    return rule_li.filter((r) => ctrlItemWorkerName(r) === clean)
  }
  const owned_set = await workerOwnedSet(query, schema, uid)
  if (!owned_set.size) return []
  const rule_li = await ctrlTriggerRuleList(env, '')
  return rule_li.filter((r) => owned_set.has(ctrlItemWorkerName(r)))
}
