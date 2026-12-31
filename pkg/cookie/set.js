// Branchless default Set-Cookie helper and custom attribute table serializer.

const FMT = [
  () => ';HttpOnly',
  (v) => ';SameSite=' + v,
  () => ';Secure',
  () => ';Partitioned',
  (v) => ';Path=' + v,
  (v) => ';Domain=' + v,
  (v) => ';Max-Age=' + Math.trunc(v)
]

export const set = (name, value, opt_li) =>
  name + '=' + value + opt_li.map(([k, v]) => FMT[k](v)).join('')

export default (name, value, max_age = 31536000) =>
  name + '=' + value + ';HttpOnly;SameSite=Lax;Path=/;Max-Age=' + Math.trunc(max_age)
