// Windows CurrentUser Root certificate store installer via built-in certutil.
import { existsSync } from 'node:fs'
import { CA_CN } from '../path.js'
import { certSha1, cmdInherit, cmdOut } from './cmd.js'

export const trustCheck = (ca_crt) => {
    if (!existsSync(ca_crt)) return false
    return cmdOut('certutil', ['-user', '-verifystore', 'Root', certSha1(ca_crt)])[0]
  },
  trustAdd = (ca_crt) => {
    cmdInherit('certutil', ['-user', '-addstore', '-f', 'Root', ca_crt])
  },
  trustRm = (ca_name = CA_CN) => {
    cmdInherit('certutil', ['-user', '-delstore', 'Root', ca_name])
  }
