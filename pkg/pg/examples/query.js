import open from '@anydb.run/pg/sql'

const tenantById = async (target, id) => {
  await using db = await open(target)
  const [query] = db,
    [row] = await query('SELECT id::text AS id, name FROM tenant WHERE id = $1::u64', [id], ['id'])
  return row ?? null
}

export default tenantById
