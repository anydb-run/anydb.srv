// Zero-regex Set-Cookie deletion helpers for default and custom cookie attributes.

import { set } from './set.js'

export const rm = (name, opt_li) => set(name, '', opt_li) + ';Max-Age=0'

export default (name) => name + '=;HttpOnly;SameSite=Lax;Path=/;Max-Age=0'
