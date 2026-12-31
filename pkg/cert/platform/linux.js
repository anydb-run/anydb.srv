// Linux distro-aware system CA anchor installer (Debian, Fedora/RHEL, Arch, openSUSE).
import { existsSync, readFileSync } from 'node:fs'
import { cmdInherit } from './cmd.js'

const ANCHOR_NAME = 'anydb-local-ca.crt',
  DISTRO_LI = [
    [
      '/usr/local/share/ca-certificates',
      '/usr/local/share/ca-certificates/' + ANCHOR_NAME,
      ['update-ca-certificates'],
      ['update-ca-certificates', '--fresh']
    ],
    [
      '/etc/pki/ca-trust/source/anchors',
      '/etc/pki/ca-trust/source/anchors/' + ANCHOR_NAME,
      ['update-ca-trust', 'extract'],
      ['update-ca-trust', 'extract']
    ],
    [
      '/etc/ca-certificates/trust-source/anchors',
      '/etc/ca-certificates/trust-source/anchors/' + ANCHOR_NAME,
      ['trust', 'extract-compat'],
      ['trust', 'extract-compat']
    ],
    [
      '/etc/pki/trust/anchors',
      '/etc/pki/trust/anchors/' + ANCHOR_NAME,
      ['update-ca-certificates'],
      ['update-ca-certificates']
    ]
  ],
  distroDetect = () => {
    for (let i = 0; i < DISTRO_LI.length; ++i) {
      if (existsSync(DISTRO_LI[i][0])) return DISTRO_LI[i]
    }
    throw Error('Unsupported Linux CA trust store layout')
  }

export const trustCheck = (ca_crt) => {
    if (!existsSync(ca_crt)) return false
    const [, anchor_path] = distroDetect()
    if (!existsSync(anchor_path)) return false
    return readFileSync(anchor_path, 'utf8') === readFileSync(ca_crt, 'utf8')
  },
  trustAdd = (ca_crt) => {
    const [, anchor_path, add_cmd] = distroDetect()
    cmdInherit('sudo', ['cp', ca_crt, anchor_path])
    cmdInherit('sudo', add_cmd)
  },
  trustRm = () => {
    const [, anchor_path, , rm_cmd] = distroDetect()
    cmdInherit('sudo', ['rm', '-f', anchor_path])
    cmdInherit('sudo', rm_cmd)
  }
