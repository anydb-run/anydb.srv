// Shared subprocess and certificate fingerprint helpers for platform trust installers.
import { spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'

export const cmdOut = (cmd, arg_li) => {
    const res = spawnSync(cmd, arg_li, { encoding: 'utf8' })
    return [res.status === 0, res.stdout || '', res.stderr || '']
  },
  cmdInherit = (cmd, arg_li) => {
    const res = spawnSync(cmd, arg_li, { stdio: 'inherit' })
    if (res.status !== 0)
      throw Error(cmd + ' ' + arg_li.join(' ') + ' failed (exit ' + String(res.status) + ')')
  },
  certSha1 = (ca_crt) =>
    new X509Certificate(readFileSync(ca_crt)).fingerprint.replaceAll(':', '').toUpperCase()
