// Content-addressed file presign, instant dedup, HEAD confirmation, and quota tracking.
import { schemaTable } from '@anydb.run/pg/schema'
import { evtRecord } from '../../evt/src/log.js'
import { bytesToHex, hashB64ToBytes, s3Head, s3PresignPut } from './s3Sign.js'

export const FILE_STATUS_PENDING = 0,
  FILE_STATUS_READY = 1,
  FILE_PRESIGN_STATE = 0,
  FILE_PRESIGN_URL = 1,
  FILE_PRESIGN_HASH = 2,
  FILE_MAX_BYTES = 20 * 1024 * 1024,
  FILE_USER_QUOTA_BYTES = 200 * 1024 * 1024,
  FILE_MIME_SET = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/avif', 'image/gif']),
  s3CfgFromEnv = (env = process.env) => [
    env.S3_ENDPOINT || 'http://127.0.0.1:' + (env.S3_PORT || '49000'),
    env.S3_REGION || 'us-east-1',
    env.S3_BUCKET || 'srv',
    env.RUSTFS_ACCESS_KEY || env.S3_ACCESS_KEY || '',
    env.RUSTFS_SECRET_KEY || env.S3_SECRET_KEY || ''
  ],
  filePresign = async (query, schema, s3_cfg, uid, env_id, hash_b64, size, mime) => {
    const hash_bytes = hashB64ToBytes(hash_b64)
    if (!Number.isSafeInteger(size) || size < 1 || size > FILE_MAX_BYTES)
      throw Error('Invalid file size')
    if (!FILE_MIME_SET.has(mime)) throw Error('Unsupported file mime type')
    const [[used, obj_status, obj_size]] = await query(
      'SELECT used_bytes::text AS used_bytes, obj_status, obj_size::text AS obj_size FROM ' +
        schemaTable(schema, 'file_presign_check') +
        '($1::u64, $2::hash32)',
      [uid, hash_bytes],
      [
        ['used_bytes', BigInt],
        ['obj_size', BigInt]
      ]
    )
    if (used + BigInt(size) > BigInt(FILE_USER_QUOTA_BYTES)) throw Error('Storage quota exceeded')
    if (obj_status !== null && Number(obj_status) === FILE_STATUS_READY) {
      if (obj_size !== BigInt(size)) throw Error('Hash size mismatch')
      const evt_id = await evtRecord(query, schema, 'file.file_ref.add', uid, env_id, {
        hash: hash_b64,
        size,
        instant: true
      })
      await query(
        'SELECT ' + schemaTable(schema, 'file_ref_add') + '($1::u64, $2::hash32, $3::u64, $4::u64)',
        [uid, hash_bytes, size, evt_id]
      )
      return [1, '', hash_b64]
    }
    if (obj_status === null) {
      const evt_id = await evtRecord(query, schema, 'file.file_obj.add', uid, env_id, {
        hash: hash_b64,
        size,
        mime
      })
      await query(
        'SELECT ' + schemaTable(schema, 'file_obj_add') + '($1::hash32, $2::u64, $3, $4::u64)',
        [hash_bytes, size, mime, evt_id]
      )
    }
    const url = await s3PresignPut(s3_cfg, hash_b64, bytesToHex(hash_bytes), mime)
    return [0, url, hash_b64]
  },
  fileConfirm = async (query, schema, s3_cfg, uid, env_id, hash_b64, fetch_fn = fetch) => {
    const hash_bytes = hashB64ToBytes(hash_b64),
      [[, obj_status, expected_size]] = await query(
        'SELECT used_bytes::text AS used_bytes, obj_status, obj_size::text AS obj_size FROM ' +
          schemaTable(schema, 'file_presign_check') +
          '($1::u64, $2::hash32)',
        [uid, hash_bytes],
        [
          ['used_bytes', BigInt],
          ['obj_size', BigInt]
        ]
      )
    if (obj_status === null) throw Error('File object not found')
    if (Number(obj_status) === FILE_STATUS_PENDING) {
      const [exists, actual_size] = await s3Head(s3_cfg, hash_b64, fetch_fn)
      if (!exists) throw Error('Uploaded object not found in storage')
      if (BigInt(actual_size) !== expected_size) throw Error('Uploaded object size mismatch')
    }
    const evt_id = await evtRecord(query, schema, 'file.file_ref.add', uid, env_id, {
        hash: hash_b64,
        size: Number(expected_size)
      }),
      [[ref_id]] = await query(
        'SELECT ' +
          schemaTable(schema, 'file_ref_add') +
          '($1::u64, $2::hash32, $3::u64, $4::u64)::text AS id',
        [uid, hash_bytes, expected_size, evt_id],
        [['id', BigInt]]
      )
    return ref_id
  }
