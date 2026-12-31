import { ctrlTriggerErrorList } from '../../../src/ctrl.js'
import { ctrlItemWorkerName, workerOwnedAssert, workerOwnedSet } from '../../../src/tpl.js'

export default async (env, query, schema, uid, worker_name, limit) => {
  const clean = String(worker_name ?? '').trim(),
    lim = limit || 50
  if (clean) {
    await workerOwnedAssert(query, schema, uid, clean)
    const err_li = await ctrlTriggerErrorList(env, clean, lim)
    return err_li.filter((e) => ctrlItemWorkerName(e) === clean)
  }
  const owned_set = await workerOwnedSet(query, schema, uid)
  if (!owned_set.size) return []
  const err_li = await ctrlTriggerErrorList(env, '', lim)
  return err_li.filter((e) => owned_set.has(ctrlItemWorkerName(e)))
}
