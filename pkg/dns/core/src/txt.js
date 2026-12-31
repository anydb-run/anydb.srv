// Multi-value DNS TXT formatting, unquoting, set merging, and ownership-tagged diff helpers.
import { domainClean, txtFormat } from '@anydb.run/x509/domain'

const QUOTED_SEG_RE = /^"[^"]*"(?:\s+"[^"]*")*$/,
  SEG_RE = /"[^"]*"/g

export const RR_ACME = '_acme-challenge',
  RR_CF_CUSTOM_HOST = '_cf-custom-hostname',
  txtUnquote = (value) => {
    const text = String(value ?? '').trim(),
      seg_li = QUOTED_SEG_RE.test(text) ? text.match(SEG_RE) : null
    return seg_li && seg_li.length ? seg_li.map((seg) => seg.slice(1, -1)).join('') : text
  },
  txtFqdn = (domain, rr = RR_ACME) => {
    const clean_domain = domainClean(domain),
      clean_rr = String(rr ?? '')
        .trim()
        .replace(/\.+$/, '')
        .toLowerCase()
    if (!clean_rr || clean_rr === '@') return clean_domain
    return clean_rr + '.' + clean_domain
  },
  txtSetMerge = (existing_li, add_li = [], drop_li = []) => {
    const norm_existing = [...new Set(existing_li.map(txtFormat))],
      drop_set = new Set(drop_li.map(txtFormat)),
      kept = norm_existing.filter((val) => !drop_set.has(val)),
      next_li = [...new Set([...kept, ...add_li.map(txtFormat)])],
      changed =
        next_li.length !== norm_existing.length ||
        next_li.some((val, idx) => val !== norm_existing[idx])
    return [changed, next_li]
  },
  // Computes [add_li, drop_li, next_li] for records owned by `owner_tag`, preserving foreign values.
  txtOwnedDiff = (existing_li, desired_li, owner_tag = '') => {
    const norm_existing = [...new Set(existing_li.map(txtFormat))],
      tagged = (val) => {
        const plain = txtUnquote(val)
        return owner_tag && !plain.startsWith(owner_tag) ? owner_tag + plain : plain
      },
      isOwned = (val) => !owner_tag || txtUnquote(val).startsWith(owner_tag),
      desired_li_norm = [...new Set(desired_li.map((v) => txtFormat(tagged(v))))],
      desired_set = new Set(desired_li_norm),
      drop_li = norm_existing.filter((val) => isOwned(val) && !desired_set.has(val)),
      existing_set = new Set(norm_existing),
      add_li = desired_li_norm.filter((val) => !existing_set.has(val)),
      [, next_li] = txtSetMerge(norm_existing, add_li, drop_li)
    return [add_li, drop_li, next_li]
  }
