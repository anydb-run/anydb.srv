import { ipFromHeaders } from './valid.js'

const KEY_LI = ['x-real-ip', 'x-forwarded-for']

export default (req) => ipFromHeaders(req.headers, KEY_LI)
