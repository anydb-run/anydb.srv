// Optional Firefox and Chromium NSS database trust sync via certutil.
import { existsSync, readdirSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join } from 'node:path'
import { CA_CN } from '../path.js'
import { cmdOut } from './cmd.js'

const certutilFind = () => {
    const candidates =
      platform() === 'darwin'
        ? ['/opt/homebrew/opt/nss/bin/certutil', '/usr/local/opt/nss/bin/certutil', 'certutil']
        : ['certutil']
    for (let i = 0; i < candidates.length; ++i) {
      const bin = candidates[i]
      if (bin.startsWith('/') && !existsSync(bin)) continue
      if (cmdOut(bin, ['-H'])[0]) return bin
    }
    return ''
  },
  hasNssDb = (dir) => existsSync(join(dir, 'cert9.db')) || existsSync(join(dir, 'cert8.db')),
  profileScan = (root) => {
    if (!existsSync(root)) return []
    const out = []
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const dir = join(root, entry.name)
      if (hasNssDb(dir)) out.push(dir)
    }
    return out
  },
  nssDbList = () => {
    const home = homedir(),
      os = platform(),
      db_li = [],
      fixed_li = [
        join(home, '.pki', 'nssdb'),
        join(home, 'snap', 'chromium', 'current', '.pki', 'nssdb')
      ]
    for (let i = 0; i < fixed_li.length; ++i) {
      if (hasNssDb(fixed_li[i])) db_li.push(fixed_li[i])
    }
    const ff_root =
      os === 'darwin'
        ? join(home, 'Library', 'Application Support', 'Firefox', 'Profiles')
        : os === 'linux'
          ? join(home, '.mozilla', 'firefox')
          : ''
    if (ff_root) db_li.push(...profileScan(ff_root))
    return db_li
  },
  nssSync = (ca_crt, add, ca_name = CA_CN) => {
    const os = platform()
    if (os !== 'darwin' && os !== 'linux') return [0, '']
    const db_li = nssDbList()
    if (!db_li.length) return [0, '']
    const certutil = certutilFind()
    if (!certutil) return [0, 'install nss/libnss3-tools for Firefox trust']
    let count = 0
    for (let i = 0; i < db_li.length; ++i) {
      const db_arg = 'sql:' + db_li[i],
        args = add
          ? ['-A', '-d', db_arg, '-t', 'C,,', '-n', ca_name, '-i', ca_crt]
          : ['-D', '-d', db_arg, '-n', ca_name]
      if (cmdOut(certutil, args)[0]) ++count
    }
    return [count, '']
  }

export default nssSync
