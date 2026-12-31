import { evtRecord } from '@anydb.run/mod/evt/src/log.js'
import { ctrlTriggerErrorList, ctrlTriggerErrorReplay } from '../../../src/ctrl.js'
import { ctrlItemWorkerName, workerOwnedSet } from '../../../src/tpl.js'

export default async (env, query, schema, uid, env_id, error_id) => {
  const clean_id = String(error_id ?? '').trim()
  if (!clean_id) throw Error('Trigger error not found or forbidden')
  const owned_set = await workerOwnedSet(query, schema, uid)
  if (!owned_set.size) throw Error('Trigger error not found or forbidden')
  const err_li = await ctrlTriggerErrorList(env, '', 500),
    hit = err_li.find((e) => String(e?.error_id ?? '').trim() === clean_id)
  if (!hit || !owned_set.has(ctrlItemWorkerName(hit)))
    throw Error('Trigger error not found or forbidden')
  const target_id = typeof hit.error_id === 'number' ? hit.error_id : clean_id,
    res = await ctrlTriggerErrorReplay(env, target_id)
  await evtRecord(query, schema, 'sslops.trigger.replay', uid, env_id, {
    error_id: clean_id
  })
  return res
}
