// Node and Bun entry selecting a real PostgreSQL connection via node:net / node:tls.

import { pgConnOpen } from './pgConn.js'
import { PG_OPT_SSL, pgEnvOpen, pgOptMerge } from './pgOpt.js'
import { pgTargetOptResolve, SSL_MODE_DISABLE } from './pgUrl.js'
import { d1WrapInProcess, isD1Binding } from './d1Wrap.js'
import { d1WrapPg } from './pgWrap.js'
import { sockNodeConnect } from './sockNode.js'

const pgOpen = async (target, opt_li = []) => {
  if (isD1Binding(target)) return d1WrapInProcess(target)
  const resolved = pgTargetOptResolve(target, opt_li, SSL_MODE_DISABLE),
    conn = await pgConnOpen(sockNodeConnect, resolved)
  return d1WrapPg(conn)
}
export const pgEnv = pgEnvOpen.bind(null, pgOpen, 'PG'),
  pgOpt = pgOptMerge

export { PG_OPT_SSL }
export default pgOpen
