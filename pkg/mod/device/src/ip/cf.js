import { ipFromHeaders } from './valid.js'

const KEY_LI = ['cf-connecting-ip']

export default (req) => ipFromHeaders(req.headers, KEY_LI)
