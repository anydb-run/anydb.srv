// Shared certificate paths, constants, and PEM helpers for @anydb.run/cert.
import { chmodSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import write from '@3-/write'

const DAY_MS = 86400000

export const CA_CN = 'AnyDB Local Dev CA',
  CA_ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' },
  MIN_VALID_MS = 30 * DAY_MS,
  CA_VALID_MS = 36500 * DAY_MS,
  LEAF_VALID_MS = 824 * DAY_MS,
  DEFAULT_DOMAIN_LI = [
    'localhost',
    '*.localhost',
    '*.anydb.local',
    'anydb.local',
    '127.0.0.1',
    '::1'
  ],
  CERT_CA_CRT = 0,
  CERT_CA_KEY = 1,
  CERT_LEAF_CRT = 2,
  CERT_LEAF_KEY = 3,
  certDirDefault = () => join(homedir(), '.anydb', 'cert'),
  certPaths = (cert_dir = certDirDefault()) => [
    join(cert_dir, 'ca.crt'),
    join(cert_dir, 'ca.key'),
    join(cert_dir, 'server.crt'),
    join(cert_dir, 'server.key')
  ],
  serialHex = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    bytes[0] &= 0x7f
    return bytes.toHex()
  },
  pemKeyEncode = (pkcs8_buf) => {
    const b64 = new Uint8Array(pkcs8_buf).toBase64(),
      line_li = []
    for (let i = 0; i < b64.length; i += 64) line_li.push(b64.slice(i, i + 64))
    return '-----BEGIN PRIVATE KEY-----\n' + line_li.join('\n') + '\n-----END PRIVATE KEY-----\n'
  },
  pemKeyDecode = (pem) =>
    Uint8Array.fromBase64(
      pem
        .replace('-----BEGIN PRIVATE KEY-----', '')
        .replace('-----END PRIVATE KEY-----', '')
        .replaceAll(/\s+/g, '')
    ),
  pemWrite = async (file_path, text, mode) => {
    await write(file_path, text)
    chmodSync(file_path, mode)
  }
