import type { PgOptionList, SqlValue } from './index.js'

export type U64Field = string | number
export type U64Column = U64Field | readonly [U64Field, BigIntConstructor | NumberConstructor]
export type Query = <T extends unknown[] = SqlValue[]>(
  sql: string,
  param_li?: readonly SqlValue[],
  u64_li?: readonly U64Column[]
) => Promise<T[]>
export type Session = [query: Query, end: () => void | Promise<void>]

declare const open: (target: unknown, opt_li?: PgOptionList) => Session | Promise<Session>
export default open
