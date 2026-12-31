// Multi-cloud DNS credential validation, masked storage, driver creation, and connectivity checks.
import { schemaTable } from '@anydb.run/pg/schema'
import { evtRecord } from '@anydb.run/mod/evt/src/log.js'
import { DNS_OPT_FETCH } from '@anydb.run/dns/driver'
import { cfDnsDriver } from '@anydb.run/dns-cloudflare/driver'
import { cfZoneList } from '@anydb.run/dns-cloudflare/zone'
import { huaweiDnsDriver } from '@anydb.run/dns-huawei/driver'
import { hwDnsReq } from '@anydb.run/dns-huawei/client'
import { hwListRecords } from '@anydb.run/dns-huawei/record'
import { aliyunDnsDriver } from '@anydb.run/dns-aliyun/driver'
import { aliDnsCall } from '@anydb.run/dns-aliyun/client'
import { aliListRecords } from '@anydb.run/dns-aliyun/record'
import { tencentDnsDriver } from '@anydb.run/dns-tencent/driver'
import { tcDnsCall } from '@anydb.run/dns-tencent/client'
import { tcListRecords } from '@anydb.run/dns-tencent/record'
import { domainClean } from '@anydb.run/x509/domain'
import { credDecrypt, credEncrypt, masterKeyGet, secretMask } from './crypto.js'

const PROVIDER_SET = new Set(['cloudflare', 'huawei', 'aliyun', 'tencent']),
  nowSec = () => Math.floor(Date.now() / 1000),
  reqStr = (val, label) => {
    const clean = String(val ?? '').trim()
    if (!clean) throw Error('Missing ' + label)
    return clean
  },
  dnsCredNormalize = (provider, raw_cred) => {
    const p = String(provider ?? '')
        .trim()
        .toLowerCase(),
      c = raw_cred && typeof raw_cred === 'object' ? raw_cred : {}
    if (!PROVIDER_SET.has(p)) throw Error('Unsupported DNS provider: ' + p)
    if (p === 'cloudflare') {
      const api_token = String(c.api_token ?? c.token ?? '').trim()
      if (api_token) return [p, { api_token }]
      return [
        p,
        {
          email: reqStr(c.email, 'Cloudflare email'),
          api_key: reqStr(c.api_key ?? c.key, 'Cloudflare api_key')
        }
      ]
    }
    if (p === 'tencent') {
      return [
        p,
        {
          secret_id: reqStr(c.secret_id ?? c.ak, 'Tencent secret_id'),
          secret_key: reqStr(c.secret_key ?? c.sk, 'Tencent secret_key')
        }
      ]
    }
    return [
      p,
      {
        ak: reqStr(c.ak ?? c.access_key, p + ' access key'),
        sk: reqStr(c.sk ?? c.secret_key, p + ' secret key')
      }
    ]
  },
  dnsCredMaskHint = (provider, cred) => {
    if (provider === 'cloudflare') {
      if (cred.api_token) return 'cf:' + secretMask(cred.api_token)
      return 'cf:' + cred.email + ' / ' + secretMask(cred.api_key)
    }
    if (provider === 'tencent') return 'tc:' + secretMask(cred.secret_id)
    return provider.slice(0, 3) + ':' + secretMask(cred.ak)
  },
  dnsCheckRun = async (provider, cred, domain = '', opt_li = []) => {
    const clean_domain = domainClean(domain)
    if (provider === 'cloudflare') {
      const token = cred.api_token ? cred.api_token : [cred.email, cred.api_key],
        zones = await cfZoneList(token, opt_li)
      return [
        true,
        'cloudflare:ok',
        { provider, zones: zones.length, match: clean_domain || zones[0]?.[1] || '' }
      ]
    }
    if (provider === 'huawei') {
      if (clean_domain) {
        const recs = await hwListRecords(cred.ak, cred.sk, clean_domain, [], opt_li)
        return [true, 'huawei:ok', { provider, domain: clean_domain, records: recs.length }]
      }
      const data = await hwDnsReq(cred.ak, cred.sk, 'GET', '/v2/zones?limit=1', undefined, opt_li)
      return [true, 'huawei:ok', { provider, zones: (data?.zones ?? []).length }]
    }
    if (provider === 'aliyun') {
      if (clean_domain) {
        const recs = await aliListRecords(cred.ak, cred.sk, clean_domain, [], opt_li)
        return [true, 'aliyun:ok', { provider, domain: clean_domain, records: recs.length }]
      }
      const data = await aliDnsCall(
        cred.ak,
        cred.sk,
        'DescribeDomains',
        [
          ['PageNumber', 1],
          ['PageSize', 1]
        ],
        opt_li
      )
      return [true, 'aliyun:ok', { provider, total: Number(data?.TotalCount ?? 0) }]
    }
    if (provider === 'tencent') {
      if (clean_domain) {
        const recs = await tcListRecords(cred.secret_id, cred.secret_key, clean_domain, [], opt_li)
        return [true, 'tencent:ok', { provider, domain: clean_domain, records: recs.length }]
      }
      const data = await tcDnsCall(
        cred.secret_id,
        cred.secret_key,
        'DescribeDomainList',
        { Offset: 0, Limit: 1 },
        opt_li
      )
      return [true, 'tencent:ok', { provider, total: Number(data?.DomainCountInfo?.AllTotal ?? 0) }]
    }
    throw Error('Unsupported DNS provider: ' + provider)
  }

export const dnsDriverBuild = (provider, cred, opt_li = []) => {
    if (provider === 'cloudflare') {
      const token = cred.api_token ? cred.api_token : [cred.email, cred.api_key]
      return cfDnsDriver(token, opt_li)
    }
    if (provider === 'huawei') return huaweiDnsDriver(cred.ak, cred.sk, opt_li)
    if (provider === 'aliyun') return aliyunDnsDriver(cred.ak, cred.sk, opt_li)
    if (provider === 'tencent') return tencentDnsDriver(cred.secret_id, cred.secret_key, opt_li)
    throw Error('Unsupported DNS provider: ' + provider)
  },
  dnsAccountList = async (query, schema, uid) => {
    const rows = await query(
      'SELECT id::text AS id, provider, label, key_hint, status, last_check_at::text AS last_check_at, last_err, created_at::text AS created_at FROM ' +
        schemaTable(schema, 'ssl_dns_list') +
        '($1::u64)',
      [uid],
      [
        ['id', BigInt],
        ['last_check_at', BigInt],
        ['created_at', BigInt]
      ]
    )
    return rows.map(
      ([id, provider, label, key_hint, status, last_check_at, last_err, created_at]) => [
        String(id),
        provider,
        label,
        key_hint,
        Number(status),
        String(last_check_at),
        last_err,
        String(created_at)
      ]
    )
  },
  dnsAccountSave = async (query, schema, env, uid, env_id, provider, label, raw_cred) => {
    const [norm_provider, cred] = dnsCredNormalize(provider, raw_cred),
      clean_label = String(label ?? '').trim() || norm_provider,
      hint = dnsCredMaskHint(norm_provider, cred),
      cred_enc = await credEncrypt(masterKeyGet(env), cred),
      evt_id = await evtRecord(query, schema, 'sslops.ssl_dns.save', uid, env_id, {
        provider: norm_provider,
        label: clean_label,
        key_hint: hint
      }),
      [[id]] = await query(
        'SELECT ' +
          schemaTable(schema, 'ssl_dns_save') +
          '($1::u64, $2, $3, $4, $5, $6::u64)::text AS id',
        [uid, norm_provider, clean_label, cred_enc, hint, evt_id],
        [['id', BigInt]]
      )
    return [String(id), norm_provider, clean_label, hint, 1]
  },
  dnsCredLoad = async (query, schema, env, uid, dns_id) => {
    const [row] = await query(
      'SELECT id::text AS id, provider, label, cred_enc, key_hint FROM ' +
        schemaTable(schema, 'ssl_dns') +
        ' WHERE id = $1::u64 AND uid = $2::u64 LIMIT 1',
      [dns_id, uid],
      [['id', BigInt]]
    )
    if (!row) throw Error('DNS credential not found')
    const [id, provider, label, cred_enc, key_hint] = row,
      cred = await credDecrypt(masterKeyGet(env), cred_enc)
    return [String(id), provider, label, cred, key_hint]
  },
  dnsAccountCheck = async (query, schema, env, uid, env_id, dns_id, domain = '') => {
    const [id, provider, , cred] = await dnsCredLoad(query, schema, env, uid, dns_id),
      opt_li = env?.SSLOPS_DNS_FETCH ? [[DNS_OPT_FETCH, env.SSLOPS_DNS_FETCH]] : [],
      now = nowSec()
    let ok = false,
      status_msg = '',
      detail = {}
    try {
      ;[ok, status_msg, detail] = await dnsCheckRun(provider, cred, domain, opt_li)
    } catch (err) {
      status_msg = String(err?.message || 'DNS check failed').slice(0, 200)
      const evt_id = await evtRecord(query, schema, 'sslops.ssl_dns.check', uid, env_id, {
        dns_id: id,
        ok: false,
        err: status_msg
      })
      await query(
        'SELECT ' +
          schemaTable(schema, 'ssl_dns_check') +
          '($1::u64, $2::u64, $3::u8, $4::u64, $5, $6::u64)',
        [id, uid, 2, now, status_msg, evt_id]
      )
      return [false, status_msg, { provider }]
    }
    const evt_id = await evtRecord(query, schema, 'sslops.ssl_dns.check', uid, env_id, {
      dns_id: id,
      ok
    })
    await query(
      'SELECT ' +
        schemaTable(schema, 'ssl_dns_check') +
        '($1::u64, $2::u64, $3::u8, $4::u64, $5, $6::u64)',
      [id, uid, ok ? 1 : 2, now, '', evt_id]
    )
    return [ok, status_msg, detail]
  },
  dnsAccountRm = async (query, schema, uid, env_id, dns_id) => {
    const evt_id = await evtRecord(query, schema, 'sslops.ssl_dns.rm', uid, env_id, {
        dns_id: String(dns_id)
      }),
      [[ok]] = await query(
        'SELECT ' + schemaTable(schema, 'ssl_dns_rm') + '($1::u64, $2::u64, $3::u64)',
        [dns_id, uid, evt_id]
      )
    return Boolean(ok)
  }
