// Domain certificate onboarding, ACME DNS-01 & Cloudflare SaaS renewal, and sys/cert/* event emission.
import { schemaTable } from '@anydb.run/pg/schema'
import { evtRecord } from '@anydb.run/mod/evt/src/log.js'
import {
  acmeAccountCreate,
  acmeCertDownload,
  acmeChallengeTrigger,
  acmeDirAll,
  acmeOrderCreate,
  acmeOrderFinalize,
  acmeOrderGet
} from '@anydb.run/acme/client'
import { csrCreate } from '@anydb.run/acme/csr'
import { accountKeyGenerate } from '@anydb.run/acme/jws'
import { cfApiCall } from '@anydb.run/dns-cloudflare/zone'
import {
  ensureHostnameWithDns,
  SAAS_ENSURE_ACTIVE,
  SAAS_OPT_WAIT
} from '@anydb.run/cdn-cloudflare/saas'
import { ACME_RR } from '@anydb.run/cert-flow/constant'
import { waitPropagation } from '@anydb.run/dns/doh'
import { DNS_OPT_FETCH, syncOwnedTxt } from '@anydb.run/dns/driver'
import {
  CERT_EVT_FAILED,
  CERT_EVT_ISSUED,
  CERT_EVT_RENEWED,
  certEventRead
} from '@anydb.run/trigger/cert'
import { domainClean } from '@anydb.run/x509/domain'
import { hex, pemToDer, sha256Bytes } from '@anydb.run/x509/encoding'
import { certValidity } from '@anydb.run/x509/x509'
import { ctrlCfgTry, ctrlTriggerTestEmit } from './ctrl.js'
import { masterKeyGet, textEncrypt } from './crypto.js'
import { dnsCredLoad, dnsDriverBuild } from './dns.js'

const MODE_SET = new Set(['acme', 'cf_saas']),
  ACME_OWNER_TAG = 'sslops:',
  ACME_POLL_MAX = 12,
  ACME_POLL_BASE_MS = 1000,
  ACME_POLL_CAP_MS = 5000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  nowSec = () => Math.floor(Date.now() / 1000),
  certPemInspect = async (cert_pem) => {
    const der = pemToDer(cert_pem),
      fp = hex(await sha256Bytes(der)),
      [, not_after_ms] = certValidity(cert_pem)
    return [fp, not_after_ms]
  },
  acmeManualRenew = async (domain, dns_driver, env) => {
    const fetch_impl = env?.SSLOPS_ACME_FETCH ?? fetch,
      doh_opt = env?.SSLOPS_DOH_OPT ?? [],
      [nonce_url, order_url, account_url] = await acmeDirAll(
        env?.ACME_DIRECTORY || undefined,
        fetch_impl
      ),
      [acct_key, thumb] = await accountKeyGenerate(),
      contact_li = env?.ACME_EMAIL ? ['mailto:' + env.ACME_EMAIL] : [],
      [kid] = await acmeAccountCreate(
        acct_key,
        account_url,
        nonce_url,
        contact_li,
        true,
        fetch_impl
      ),
      ctx = [acct_key, thumb, kid, nonce_url, order_url],
      names = [domain, '*.' + domain],
      [ord_url, finalize_url, chal_li] = await acmeOrderCreate(ctx, names, fetch_impl),
      val_li = chal_li.map(([, v]) => v)
    try {
      if (val_li.length) {
        await syncOwnedTxt(dns_driver, domain, ACME_RR, val_li, ACME_OWNER_TAG)
        const ok = await waitPropagation(
          ACME_RR + '.' + domain,
          val_li.map((v) => ACME_OWNER_TAG + v),
          doh_opt
        )
        if (!ok) throw Error('DNS-01 TXT propagation timed out')
        await acmeChallengeTrigger(
          ctx,
          chal_li.map(([u]) => u),
          fetch_impl
        )
      }
      const wait_fn = typeof env?.SSLOPS_ACME_WAIT === 'function' ? env.SSLOPS_ACME_WAIT : sleep
      let status = '',
        cert_url = ''
      for (let i = 0; i < ACME_POLL_MAX; ++i) {
        ;[status, , cert_url] = await acmeOrderGet(ctx, ord_url, fetch_impl)
        if (status === 'ready' || status === 'valid') break
        if (status === 'invalid') throw Error('ACME order invalid')
        if (i + 1 < ACME_POLL_MAX)
          await wait_fn(Math.min(ACME_POLL_CAP_MS, ACME_POLL_BASE_MS * 2 ** i))
      }
      const [key_pem, csr] = await csrCreate(domain, names)
      if (status === 'ready') {
        ;[status, cert_url] = await acmeOrderFinalize(ctx, finalize_url, csr, fetch_impl)
      }
      if (status !== 'valid' || !cert_url) throw Error('ACME finalize pending: ' + status)
      const cert_pem = await acmeCertDownload(ctx, cert_url, fetch_impl)
      return { cert_pem, key_pem }
    } finally {
      if (val_li.length)
        await syncOwnedTxt(dns_driver, domain, ACME_RR, [], ACME_OWNER_TAG).catch(() => {})
    }
  }

export const certEventBuild = (
    event_kind,
    tenant_id,
    domain,
    cert_version,
    fingerprint_sha256,
    not_after_ms,
    extra = {}
  ) => {
    const clean = domainClean(domain),
      ev = {
        source_path: 'sys/cert/' + clean,
        event_kind,
        payload: {
          tenant_id: String(tenant_id),
          domain: clean,
          cert_version,
          fingerprint_sha256,
          not_after_ms,
          event_kind,
          ...extra
        }
      }
    certEventRead(ev)
    return ev
  },
  certList = async (query, schema, uid) => {
    const rows = await query(
      'SELECT id::text AS id, dns_id::text AS dns_id, domain, mode, stage, cert_version::text AS cert_version, fingerprint_sha256, not_after_ms::text AS not_after_ms, last_err, updated_at::text AS updated_at FROM ' +
        schemaTable(schema, 'ssl_cert_list') +
        '($1::u64)',
      [uid],
      [
        ['id', BigInt],
        ['dns_id', BigInt],
        ['cert_version', BigInt],
        ['not_after_ms', BigInt],
        ['updated_at', BigInt]
      ]
    )
    return rows.map(
      ([
        id,
        dns_id,
        domain,
        mode,
        stage,
        cert_version,
        fingerprint_sha256,
        not_after_ms,
        last_err,
        updated_at
      ]) => [
        String(id),
        String(dns_id),
        domain,
        mode,
        stage,
        Number(cert_version),
        fingerprint_sha256,
        Number(not_after_ms),
        last_err,
        String(updated_at)
      ]
    )
  },
  certUpsert = async (query, schema, uid, env_id, dns_id, raw_domain, mode = 'acme') => {
    const clean = domainClean(raw_domain),
      clean_mode = String(mode ?? 'acme')
        .trim()
        .toLowerCase()
    if (!clean || !clean.includes('.')) throw Error('Invalid domain name')
    if (!MODE_SET.has(clean_mode)) throw Error('Unsupported cert mode: ' + clean_mode)
    const [dns_hit] = await query(
      'SELECT 1 FROM ' +
        schemaTable(schema, 'ssl_dns') +
        ' WHERE id = $1::u64 AND uid = $2::u64 LIMIT 1',
      [dns_id, uid]
    )
    if (!dns_hit) throw Error('DNS credential not found')
    const evt_id = await evtRecord(query, schema, 'sslops.ssl_cert.upsert', uid, env_id, {
        dns_id: String(dns_id),
        domain: clean,
        mode: clean_mode
      }),
      [[id]] = await query(
        'SELECT ' +
          schemaTable(schema, 'ssl_cert_upsert') +
          '($1::u64, $2::u64, $3, $4, $5, $6::u64)::text AS id',
        [uid, dns_id, clean, clean_mode, 'pending', evt_id],
        [['id', BigInt]]
      )
    return [String(id), clean, clean_mode, 'pending']
  },
  certEventDispatch = async (env, ev) => {
    if (typeof env?.SSLOPS_EVENT_EMIT === 'function') {
      await env.SSLOPS_EVENT_EMIT(ev)
      return true
    }
    if (ctrlCfgTry(env)) {
      await ctrlTriggerTestEmit(env, ev)
      return true
    }
    return false
  },
  certRenewExec = async (query, schema, env, uid, env_id, cert_id) => {
    const [row] = await query(
      'SELECT id::text AS id, dns_id::text AS dns_id, domain, mode, cert_version::text AS cert_version FROM ' +
        schemaTable(schema, 'ssl_cert') +
        ' WHERE id = $1::u64 AND uid = $2::u64 LIMIT 1',
      [cert_id, uid],
      [
        ['id', BigInt],
        ['dns_id', BigInt],
        ['cert_version', BigInt]
      ]
    )
    if (!row) throw Error('Certificate record not found')
    const [id, dns_id, domain, mode, prev_ver_big] = row,
      prev_ver = Number(prev_ver_big),
      [, provider, , cred] = await dnsCredLoad(query, schema, env, uid, dns_id),
      dns_opt = env?.SSLOPS_DNS_FETCH ? [[DNS_OPT_FETCH, env.SSLOPS_DNS_FETCH]] : [],
      dns_driver = dnsDriverBuild(provider, cred, dns_opt),
      tenant_id = String(env?.ANYDB_TENANT_ID || uid),
      now = nowSec()
    let cert_pem = '',
      key_pem = '',
      fp = '',
      not_after_ms = 0,
      stage = 'active'
    try {
      if (mode === 'cf_saas') {
        if (typeof env?.SSLOPS_SAAS_RUN === 'function') {
          const out = await env.SSLOPS_SAAS_RUN({ domain, dns_driver, provider, cred, env })
          cert_pem = String(out.cert_pem ?? '')
          key_pem = String(out.key_pem ?? '')
          fp = String(out.fingerprint_sha256 ?? '')
          not_after_ms = Number(out.not_after_ms ?? 0)
          stage = String(out.stage || 'active')
        } else {
          const cf_token = String(env?.CF_SAAS_TOKEN || cred.api_token || '').trim(),
            zone_id = String(env?.CF_SAAS_ZONE_ID ?? '').trim()
          if (!cf_token || !zone_id)
            throw Error('Missing CF_SAAS_TOKEN or CF_SAAS_ZONE_ID for cf_saas renewal')
          const zone = (path, method = 'GET', body) =>
              cfApiCall(cf_token, '/zones/' + zone_id + '/' + path, method, body, dns_opt).then(
                (data) => data.result
              ),
            [status, saas_row] = await ensureHostnameWithDns(zone, dns_driver, domain, [
              [SAAS_OPT_WAIT, () => Promise.resolve()]
            ])
          if (status !== SAAS_ENSURE_ACTIVE) throw Error('Cloudflare SaaS status=' + status)
          const exp_iso = saas_row?.ssl?.certificates?.[0]?.expires_on || saas_row?.ssl?.expires_on
          not_after_ms = exp_iso ? Date.parse(exp_iso) : Date.now() + 90 * 86_400_000
          fp = hex(await sha256Bytes('cf-saas:' + domain + ':' + String(saas_row?.id ?? '')))
        }
      } else {
        const out =
          typeof env?.SSLOPS_ACME_RUN === 'function'
            ? await env.SSLOPS_ACME_RUN({ domain, dns_driver, provider, cred, env })
            : await acmeManualRenew(domain, dns_driver, env)
        cert_pem = String(out.cert_pem ?? '')
        key_pem = String(out.key_pem ?? '')
        fp = String(out.fingerprint_sha256 ?? '')
        not_after_ms = Number(out.not_after_ms ?? 0)
      }
      if (cert_pem && (!fp || !not_after_ms)) {
        const [parsed_fp, parsed_exp] = await certPemInspect(cert_pem)
        if (!fp) fp = parsed_fp
        if (!not_after_ms) not_after_ms = parsed_exp
      }
      const next_ver = prev_ver + 1,
        key_enc = key_pem ? await textEncrypt(masterKeyGet(env), key_pem) : '',
        evt_kind = prev_ver === 0 ? CERT_EVT_ISSUED : CERT_EVT_RENEWED,
        ev = certEventBuild(evt_kind, tenant_id, domain, next_ver, fp, not_after_ms),
        evt_id = await evtRecord(query, schema, 'sslops.ssl_cert.renew', uid, env_id, {
          cert_id: String(id),
          domain,
          stage,
          cert_version: next_ver,
          fingerprint_sha256: fp
        })
      await query(
        'SELECT ' +
          schemaTable(schema, 'ssl_cert_renew') +
          '($1::u64, $2::u64, $3, $4::u64, $5, $6::u64, $7, $8, $9, $10::u64, $11::u64)',
        [id, uid, stage, next_ver, fp, not_after_ms, cert_pem, key_enc, '', now, evt_id]
      )
      const dispatched = await certEventDispatch(env, ev)
      return [String(id), domain, stage, next_ver, fp, not_after_ms, dispatched, ev]
    } catch (err) {
      const msg = String(err?.message || 'Certificate renewal failed').slice(0, 240),
        ev = certEventBuild(CERT_EVT_FAILED, tenant_id, domain, prev_ver, '', 0, {
          err_code: String(err?.code || 'RENEW_FAILED'),
          err_msg: msg
        }),
        evt_id = await evtRecord(query, schema, 'sslops.ssl_cert.renew', uid, env_id, {
          cert_id: String(id),
          domain,
          stage: 'failed',
          err: msg
        })
      await query(
        'SELECT ' +
          schemaTable(schema, 'ssl_cert_renew') +
          '($1::u64, $2::u64, $3, $4::u64, $5, $6::u64, $7, $8, $9, $10::u64, $11::u64)',
        [id, uid, 'failed', prev_ver, '', 0, '', '', msg, now, evt_id]
      )
      await certEventDispatch(env, ev).catch(() => {})
      throw err
    }
  },
  certRm = async (query, schema, uid, env_id, cert_id) => {
    const evt_id = await evtRecord(query, schema, 'sslops.ssl_cert.rm', uid, env_id, {
        cert_id: String(cert_id)
      }),
      [[ok]] = await query(
        'SELECT ' + schemaTable(schema, 'ssl_cert_rm') + '($1::u64, $2::u64, $3::u64)',
        [cert_id, uid, evt_id]
      )
    return Boolean(ok)
  }
