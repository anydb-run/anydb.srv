// Text in both directions preserves all 64/128 bits across the workerd JSON bridge.
import { ERR_CONFIG, ERR_TYPE, pgErr } from './pgErr.js'

const U64_MAX = '18446744073709551615',
  DECIMAL_RE = /^(0|[1-9][0-9]*)$/,
  invalid = (kind, field) => pgErr(ERR_TYPE, 'invalid ' + kind + ' at ' + field),
  decimal = (value, field, max, kind) => {
    const text = typeof value === 'bigint' ? String(value) : value
    if (
      typeof text !== 'string' ||
      text.length > max.length ||
      (text.length === max.length && text > max) ||
      !DECIMAL_RE.test(text)
    )
      throw invalid(kind, field)
    return text
  }

export const U128 = Symbol('u128'),
  U128_MAX = '340282366920938463463374607431768211455',
  paramEncode = (param_li) => {
    let out = param_li
    for (let i = 0; i < param_li.length; ++i) {
      const val = param_li[i]
      if (typeof val === 'bigint') {
        if (out === param_li) out = param_li.slice()
        out[i] = String(val)
      } else if (Number.isInteger(val) && !Number.isSafeInteger(val))
        throw pgErr(ERR_TYPE, 'unsafe integer at $' + (i + 1) + ', bind a bigint or decimal string')
    }
    return out
  },
  // Resolve column names once per result, never guess types from numeric-looking text.
  u64Decode = (row_li, name_li, field_li) => {
    if (!row_li.length) return row_li
    const seen = field_li.length > 1 ? new Set() : null
    for (const spec of field_li) {
      const [field, cast] = Array.isArray(spec) ? spec : [spec, Number],
        index = typeof field === 'string' ? name_li.indexOf(field) : field
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= name_li.length ||
        (typeof field === 'string' && name_li.lastIndexOf(field) !== index) ||
        seen?.has(index) ||
        (cast !== Number && cast !== BigInt && cast !== U128)
      )
        throw pgErr(ERR_CONFIG, 'unknown, duplicate or invalid u64 field: ' + String(field))
      seen?.add(index)
      const label = name_li[index] + ' [' + index + ']',
        is_u128 = cast === U128,
        max = is_u128 ? U128_MAX : U64_MAX,
        kind = is_u128 ? 'u128' : 'u64',
        fn = is_u128 ? BigInt : cast
      for (const row of row_li) {
        const value = row[index]
        if (value === null) continue
        if (typeof value === 'number') {
          if (!Number.isSafeInteger(value) || value < 0)
            throw pgErr(
              ERR_TYPE,
              'unsafe ' +
                kind +
                ' at ' +
                label +
                ', return the column as text and configure ' +
                (is_u128 ? 'U128' : 'BigInt')
            )
          if (fn === BigInt) row[index] = BigInt(value)
          continue
        }
        const decoded = fn(decimal(value, label, max, kind))
        if (fn === Number && !Number.isSafeInteger(decoded))
          throw pgErr(
            ERR_TYPE,
            'u64 overflow at ' + label + ', configure [' + JSON.stringify(field) + ', BigInt]'
          )
        row[index] = decoded
      }
    }
    return row_li
  }
