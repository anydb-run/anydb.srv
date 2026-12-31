// Explicit AnyDB builds keep the D1 interface without the socket fallback.
import { d1WrapInProcess } from './d1Wrap.js'
import { PG_OPT_SSL, pgEnvOpen, pgOptMerge } from './pgOpt.js'

const pgOpen = async (binding) => d1WrapInProcess(binding)
export const pgEnv = pgEnvOpen.bind(null, pgOpen, 'HYPERDRIVE'),
  pgOpt = pgOptMerge

export { PG_OPT_SSL }
export default pgOpen
