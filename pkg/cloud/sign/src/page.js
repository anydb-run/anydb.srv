// Consistent forward and reverse async page iterator for cloud inventory APIs.
export default async function* pages(read, size, reverse = false) {
  if (!Number.isSafeInteger(size) || size < 1) throw Error('Invalid page size')
  let [rows, total] = await read(1, size)
  if (
    !Number.isSafeInteger(total) ||
    total < 0 ||
    !Array.isArray(rows) ||
    rows.length !== Math.min(total, size)
  )
    throw Error('Incomplete paginated list')
  if (!total) return
  const last = Math.ceil(total / size)
  if (!reverse || last === 1) yield rows
  if (last === 1) return
  const step = reverse ? -1 : 1
  for (let page = reverse ? last : 2; page >= 1 && page <= last; page += step) {
    const start = (page - 1) * size,
      expected = Math.min(size, total - start)
    let count
    ;[rows, count] = await read(page, size)
    if (
      !Array.isArray(rows) ||
      rows.length !== expected ||
      !Number.isSafeInteger(count) ||
      count > total ||
      count < (reverse ? start + expected : total)
    )
      throw Error('Paginated list changed during pagination')
    yield rows
  }
}
