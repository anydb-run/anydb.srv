// Backend-agnostic WebC UserConf API adapter with direct SHA-256 S3 logo upload.
import { logoUrl } from '../logo/src/url.js'
import rpcCall from './rpc.js'

const EMAIL = 1,
  PHONE = 5,
  SIGNUP = 2,
  fileSha256B64 = async (file) => {
    const buf = await file.arrayBuffer(),
      bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', buf))
    return bytes.toBase64({ alphabet: 'base64url', omitPadding: true })
  },
  userConfApi = (captcha_open, img_origin = '', api_origin = '') => {
    const call = (path, arg_li = []) => rpcCall(path, arg_li, captcha_open, api_origin),
      load = () => call('/user/profile'),
      rename = (_, name) => call('/user/name', [name]),
      password = (_, cur_pwd, next_pwd) => call('/user/password', [cur_pwd, next_pwd]),
      contactOps = (kind) => [
        (_, prev, next, code) => call('/user/contact/save', [kind, prev, next, code]),
        (_, val) => call('/user/contact/promote', [kind, val]),
        (_, val) => call('/user/contact/remove', [kind, val])
      ],
      send = (kind, target) => call('/auth/code/send', [kind, target, SIGNUP]),
      logoSave = async (_, crop_res, prev_hash = '') => {
        const [source_file, x, y, size] = crop_res
        let hash_b64 = prev_hash
        if (source_file) {
          hash_b64 = await fileSha256B64(source_file)
          const [state, put_url] = await call('/file/presign', [
            hash_b64,
            source_file.size,
            source_file.type || 'image/png'
          ])
          if (state === 0) {
            const put_res = await fetch(put_url, {
              method: 'PUT',
              headers: { 'content-type': source_file.type || 'image/png' },
              body: source_file
            })
            if (!put_res.ok) throw Error('Logo upload failed HTTP ' + put_res.status)
            await call('/file/confirm', [hash_b64])
          }
        }
        const saved = await call('/logo/set', [hash_b64, x, y, size])
        return [saved, logoUrl(img_origin, saved[0], saved[1], saved[2], saved[3], 128)]
      }
    return [
      load,
      rename,
      logoSave,
      [send.bind(null, EMAIL), ...contactOps(EMAIL)],
      [send.bind(null, PHONE), ...contactOps(PHONE)],
      password
    ]
  }

export default userConfApi
