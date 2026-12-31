// macOS System Keychain trust store installer and status checker.
import { existsSync } from 'node:fs'
import { CA_CN } from '../path.js'
import { certSha1, cmdInherit, cmdOut } from './cmd.js'

const KEYCHAIN = '/Library/Keychains/System.keychain'

export const trustCheck = (ca_crt) => {
    if (!existsSync(ca_crt)) return false
    const [ok, out] = cmdOut('security', ['find-certificate', '-a', '-Z', '-c', CA_CN, KEYCHAIN])
    return ok && out.toUpperCase().includes(certSha1(ca_crt))
  },
  trustAdd = (ca_crt) => {
    cmdInherit('sudo', [
      'security',
      'add-trusted-cert',
      '-d',
      '-r',
      'trustRoot',
      '-k',
      KEYCHAIN,
      ca_crt
    ])
  },
  trustRm = (ca_name = CA_CN) => {
    cmdInherit('sudo', ['security', 'delete-certificate', '-c', ca_name, KEYCHAIN])
  }
