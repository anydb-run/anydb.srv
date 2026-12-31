// Zero-allocation defaults array unpacker for numeric-indexed option tuples.

export default (def_li, opt_li) => {
  if (!opt_li?.length) return def_li
  const cfg = def_li.slice()
  for (const [k, v] of opt_li) cfg[k] = v
  return cfg
}
