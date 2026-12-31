// workerd entry using in-process bindings first and cloudflare:sockets as fallback.

import { pgConnOpen } from './pgConn.js'
import { PG_OPT_SSL, pgEnvOpen, pgOptMerge } from './pgOpt.js'
import { pgTargetOptResolve, SSL_MODE_PREFER } from './pgUrl.js'
import { d1WrapInProcess, isD1Binding } from './d1Wrap.js'
import { d1WrapPg } from './pgWrap.js'

const pgOpen = async (target, opt_li = []) => {
  if (isD1Binding(target)) return d1WrapInProcess(target)
  const resolved = pgTargetOptResolve(target, opt_li, SSL_MODE_PREFER),
    { sockCfConnect } = await import('./sockCf.js'),
    conn = await pgConnOpen(sockCfConnect, resolved)
  return d1WrapPg(conn)
}
export const pgEnv = pgEnvOpen.bind(null, pgOpen, 'HYPERDRIVE'),
  pgOpt = pgOptMerge

export { PG_OPT_SSL }
export default pgOpen
