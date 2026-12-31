// Logo metadata stores original SHA-256 binary hash and pixel crop coordinates.
import { schemaTable } from '@anydb.run/pg/schema'
import { evtRecord } from '../../evt/src/log.js'
import { bytesToHashB64, hashB64ToBytes } from '../../file/src/s3Sign.js'

const MIN_CROP_SIZE = 256

export const logoSet = async (query, schema, uid, env_id, hash_b64, x, y, size) => {
    const hash_bytes = hashB64ToBytes(hash_b64)
    if (
      !Number.isInteger(x) ||
      x < 0 ||
      !Number.isInteger(y) ||
      y < 0 ||
      !Number.isInteger(size) ||
      size < MIN_CROP_SIZE
    )
      throw Error('Invalid logo crop coordinates')
    const evt_id = await evtRecord(query, schema, 'logo.logo.set', uid, env_id, {
      hash: hash_b64,
      x,
      y,
      size
    })
    await query(
      'SELECT ' +
        schemaTable(schema, 'logo_set') +
        '($1::u64, $2::hash32, $3::u32, $4::u32, $5::u32, $6::u64)',
      [uid, hash_bytes, x, y, size, evt_id]
    )
    return [hash_b64, x, y, size]
  },
  logoGet = async (query, schema, uid) => {
    const [row] = await query(
      'SELECT hash, x, y, size FROM ' + schemaTable(schema, 'logo_get') + '($1::u64)',
      [uid]
    )
    if (!row) return null
    return [bytesToHashB64(row[0]), Number(row[1]), Number(row[2]), Number(row[3])]
  }
