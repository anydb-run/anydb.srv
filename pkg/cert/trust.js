// Dynamic cross-platform OS and NSS trust store dispatcher.
import { platform } from 'node:os'
import nssSync from './platform/nss.js'

const platformLoad = async () => {
  const os = platform()
  if (os === 'darwin') return import('./platform/darwin.js')
  if (os === 'linux') return import('./platform/linux.js')
  if (os === 'win32') return import('./platform/win32.js')
  throw Error('Unsupported OS for cert trust: ' + os)
}

export const trustCheck = async (ca_crt) => (await platformLoad()).trustCheck(ca_crt),
  trustInstall = async (ca_crt) => {
    const mod = await platformLoad()
    mod.trustAdd(ca_crt)
    const [nss_count, nss_hint] = nssSync(ca_crt, true)
    return [true, nss_count, nss_hint]
  },
  trustUninstall = async () => {
    const mod = await platformLoad()
    mod.trustRm()
    const [nss_count] = nssSync('', false)
    return [true, nss_count]
  }
