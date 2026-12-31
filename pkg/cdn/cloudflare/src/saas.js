// Cloudflare SaaS Custom Hostname sync and DNS-driver-injected DCV/ownership automation.
import { waitPropagation } from '@anydb.run/dns/doh'
import { syncOwnedTxt, syncTxt } from '@anydb.run/dns/driver'
import { dnsRrFromFqdn } from '@anydb.run/dns/record'
import { domainClean, txtFormat } from '@anydb.run/x509/domain'
import { MIN_PER_DAY, nowMin, renewAt } from '@anydb.run/x509/time'

const PATH = 'custom_hostnames',
  SSL = { type: 'dv', method: 'http' },
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  normalized = (id) => id?.replaceAll('-', '').toLowerCase(),
  hostnameRead = async (zone, domain) => {
    const rows = await zone(PATH + '?hostname=' + encodeURIComponent(domain)),
      row = rows.find((item) => item.hostname === domain)
    if (row?.custom_origin_server) throw Error('Preserving custom origin')
    if (!row && (await zone(PATH + '?per_page=100')).length >= 100)
      throw Error('Check free custom hostname quota')
    return row
  },
  hostnameCreate = (zone, hostname, ssl = SSL) => zone(PATH, 'POST', { hostname, ssl }),
  hostnameReady = (row) => row.status === 'active' && row.ssl?.status === 'active',
  validity = (row, min) => {
    const { ssl } = row
    let expiry = Infinity,
      due = Infinity
    const leaves = (ssl.certificates ?? []).filter((cert) =>
      Number.isFinite(Date.parse(cert.expires_on))
    )
    for (const cert of leaves.length ? leaves : [ssl]) {
      const end = nowMin(Date.parse(cert.expires_on))
      if (!Number.isFinite(end)) continue
      const from = nowMin(Date.parse(cert.not_before ?? cert.issued_on ?? cert.uploaded_on)),
        start =
          Number.isFinite(from) && from < end
            ? from
            : end - (cert.validity_days || ssl.validity_days || 90) * MIN_PER_DAY
      expiry = Math.min(expiry, end)
      due = Math.min(due, renewAt(start, end))
    }
    if (expiry === Infinity) expiry = null
    if (!hostnameReady(row)) return [expiry, min + 5]
    if (expiry === null) return [null, min + MIN_PER_DAY]
    if (due <= min) due = min + (expiry - min <= MIN_PER_DAY ? 60 : MIN_PER_DAY)
    return [expiry, due]
  },
  ensureOptParse = (opt_li, domain) => {
    const out = [domainClean(domain), '', 'txt', [], sleep, 5, 2000, null]
    for (let i = 0; i < opt_li.length; ++i) {
      const [key, val] = opt_li[i],
        idx = key - 1
      if (idx < 0 || idx >= out.length) throw Error('Unknown SaaS option key: ' + key)
      out[idx] = val
    }
    return out
  },
  txtChallengesOf = (row, dns_domain) => {
    const by_fqdn = new Map(),
      addPair = (fqdn_raw, val) => {
        const fqdn = domainClean(fqdn_raw),
          rr = dnsRrFromFqdn(fqdn, dns_domain)
        if (!fqdn || !val) return
        let entry = by_fqdn.get(fqdn)
        if (!entry) {
          entry = [rr, []]
          by_fqdn.set(fqdn, entry)
        }
        if (!entry[1].includes(val)) entry[1].push(val)
      }
    if (
      row.status !== 'active' &&
      row.ownership_verification?.type === 'txt' &&
      row.ownership_verification.name &&
      row.ownership_verification.value
    )
      addPair(row.ownership_verification.name, row.ownership_verification.value)
    for (const rec of row.ssl?.validation_records ?? []) {
      if (rec?.txt_name && rec?.txt_value) addPair(rec.txt_name, rec.txt_value)
    }
    return by_fqdn
  },
  txtPublish = async (dns_driver, dns_domain, by_fqdn, written_map, owner_tag, signal) => {
    for (const [fqdn, [rr, val_li]] of by_fqdn) {
      if (owner_tag) {
        const [, next_li] = await syncOwnedTxt(
            dns_driver,
            dns_domain,
            rr,
            val_li,
            owner_tag,
            signal
          ),
          tag_vals = val_li.map((v) => txtFormat(owner_tag + v))
        written_map.set(fqdn, [rr, tag_vals.filter((v) => next_li.includes(v))])
      } else {
        const fmt_li = val_li.map(txtFormat)
        await syncTxt(dns_driver, dns_domain, rr, fmt_li, [], signal)
        const prev = written_map.get(fqdn)?.[1] ?? []
        written_map.set(fqdn, [rr, [...new Set([...prev, ...fmt_li])]])
      }
    }
  },
  txtCleanup = async (dns_driver, dns_domain, written_map, owner_tag, signal) => {
    let cleaned = 0
    for (const [, [rr, val_li]] of written_map) {
      if (owner_tag) {
        const [changed] = await syncOwnedTxt(dns_driver, dns_domain, rr, [], owner_tag, signal)
        if (changed) cleaned += val_li.length
      } else if (val_li.length) {
        const changed = await syncTxt(dns_driver, dns_domain, rr, [], val_li, signal)
        if (changed) cleaned += val_li.length
      }
    }
    return cleaned
  }

export const SAAS_OPT_ROOT_DOMAIN = 1,
  SAAS_OPT_OWNER_TAG = 2,
  SAAS_OPT_SSL_METHOD = 3,
  SAAS_OPT_PROP_OPT = 4,
  SAAS_OPT_WAIT = 5,
  SAAS_OPT_MAX_POLL = 6,
  SAAS_OPT_POLL_MS = 7,
  SAAS_OPT_SIGNAL = 8,
  SAAS_ENSURE_STATUS = 0,
  SAAS_ENSURE_ROW = 1,
  SAAS_ENSURE_CLEANED = 2,
  SAAS_ENSURE_ACTIVE = 1,
  SAAS_ENSURE_PENDING = 2,
  SAAS_ENSURE_DOH_TIMEOUT = 3,
  open = (zone) => async (domain, min, previous, last) => {
    let row = await hostnameRead(zone, domain),
      validation = row && normalized(row.id) === normalized(previous) ? last : null,
      changed = 0
    if (!row) {
      row = await hostnameCreate(zone, domain)
      changed = 1
    } else if (
      row.status === 'active' &&
      row.ssl.method === 'http' &&
      ['pending_validation', 'validation_timed_out'].includes(row.ssl.status)
    ) {
      if (!validation || min - validation >= MIN_PER_DAY) {
        await zone(PATH + '/' + row.id, 'PATCH', { ssl: SSL })
        validation = min
        changed = 1
      }
    }
    return [
      [changed, 0, 1 - changed],
      [row.id, row.status, row.ssl.status, ...validity(row, min), validation],
      row.status !== 'active' &&
      row.ownership_verification?.type === 'txt' &&
      row.ownership_verification.name === '_cf-custom-hostname.' + domain
        ? row.ownership_verification.value
        : null
    ]
  },
  // Automates CF Custom Hostname TXT ownership & DCV via an injected @anydb.run/dns driver.
  ensureHostnameWithDns = async (zone, dns_driver, domain, opt_li = []) => {
    const clean = domainClean(domain),
      [root_domain, owner_tag, ssl_method, prop_opt_li, wait_fn, max_poll, poll_ms, signal] =
        ensureOptParse(opt_li, clean),
      dns_domain = domainClean(root_domain || clean),
      ssl_cfg = { type: 'dv', method: ssl_method },
      written_map = new Map()

    let row = await hostnameRead(zone, clean)
    if (!row) row = await hostnameCreate(zone, clean, ssl_cfg)

    if (!hostnameReady(row)) {
      const challenge_map = txtChallengesOf(row, dns_domain)
      if (challenge_map.size) {
        await txtPublish(dns_driver, dns_domain, challenge_map, written_map, owner_tag, signal)
        for (const [fqdn, [, val_li]] of challenge_map) {
          const expected = owner_tag ? val_li.map((v) => owner_tag + v) : val_li,
            ok = await waitPropagation(fqdn, expected, prop_opt_li)
          if (!ok) return [SAAS_ENSURE_DOH_TIMEOUT, row, 0]
        }
      }
      for (let attempt = 0; attempt < max_poll && !hostnameReady(row); ++attempt) {
        signal?.throwIfAborted()
        if (
          ['pending_validation', 'validation_timed_out', 'initializing'].includes(row.ssl?.status)
        ) {
          const patched = await zone(PATH + '/' + row.id, 'PATCH', { ssl: ssl_cfg })
          if (patched) row = patched
        }
        if (hostnameReady(row)) break
        if (poll_ms > 0) await wait_fn(poll_ms)
        const latest = await hostnameRead(zone, clean)
        if (latest) row = latest
        const extra_map = txtChallengesOf(row, dns_domain)
        if (extra_map.size)
          await txtPublish(dns_driver, dns_domain, extra_map, written_map, owner_tag, signal)
      }
    }

    if (hostnameReady(row)) {
      const cleaned = await txtCleanup(dns_driver, dns_domain, written_map, owner_tag, signal)
      return [SAAS_ENSURE_ACTIVE, row, cleaned]
    }
    return [SAAS_ENSURE_PENDING, row, 0]
  }
