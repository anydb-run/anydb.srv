#!/usr/bin/env node
import { env } from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'

const ENC = new TextEncoder(),
  HEX = Array.from({ length: 256 }, (_, idx) => idx.toString(16).padStart(2, '0')),
  SERVICE = 's3',
  WAIT_LIMIT = 60,
  WAIT_MS = 500,
  CORS_XML =
    '<CORSConfiguration><CORSRule>' +
    '<AllowedOrigin>*</AllowedOrigin>' +
    '<AllowedMethod>PUT</AllowedMethod>' +
    '<AllowedMethod>GET</AllowedMethod>' +
    '<AllowedMethod>HEAD</AllowedMethod>' +
    '<AllowedHeader>Content-Type</AllowedHeader>' +
    '<AllowedHeader>x-amz-content-sha256</AllowedHeader>' +
    '<AllowedHeader>x-amz-date</AllowedHeader>' +
    '<AllowedHeader>x-amz-meta-*</AllowedHeader>' +
    '<ExposeHeader>ETag</ExposeHeader>' +
    '<MaxAgeSeconds>3600</MaxAgeSeconds>' +
    '</CORSRule></CORSConfiguration>',
  hexOf = (buf) => {
    const view = new Uint8Array(buf)
    let out = ''
    for (let i = 0; i < view.length; ++i) out += HEX[view[i]]
    return out
  },
  sha256Hex = async (data) =>
    hexOf(
      await crypto.subtle.digest('SHA-256', typeof data === 'string' ? ENC.encode(data) : data)
    ),
  hmacRaw = async (key, data) => {
    const crypto_key = await crypto.subtle.importKey(
      'raw',
      typeof key === 'string' ? ENC.encode(key) : key,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    )
    return new Uint8Array(
      await crypto.subtle.sign(
        'HMAC',
        crypto_key,
        typeof data === 'string' ? ENC.encode(data) : data
      )
    )
  },
  stampNow = () => {
    const full = new Date()
      .toISOString()
      .replaceAll('-', '')
      .replaceAll(':', '')
      .replace(/\.\d+Z$/, 'Z')
    return [full, full.slice(0, 8)]
  },
  signReq = async (
    endpoint,
    region,
    access_key,
    secret_key,
    method,
    path,
    query,
    body,
    content_type
  ) => {
    const url = new URL(endpoint),
      [amz_date, day] = stampNow(),
      payload_hash = await sha256Hex(body),
      header_li = [
        ['host', url.host],
        ['x-amz-content-sha256', payload_hash],
        ['x-amz-date', amz_date]
      ]
    if (content_type) header_li.push(['content-type', content_type])
    header_li.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    const canonical_headers = header_li.map(([k, v]) => k + ':' + v + '\n').join(''),
      signed_headers = header_li.map(([k]) => k).join(';'),
      canonical_req =
        method +
        '\n' +
        path +
        '\n' +
        query +
        '\n' +
        canonical_headers +
        '\n' +
        signed_headers +
        '\n' +
        payload_hash,
      scope = day + '/' + region + '/' + SERVICE + '/aws4_request',
      string_to_sign =
        'AWS4-HMAC-SHA256\n' + amz_date + '\n' + scope + '\n' + (await sha256Hex(canonical_req)),
      k_date = await hmacRaw('AWS4' + secret_key, day),
      k_region = await hmacRaw(k_date, region),
      k_service = await hmacRaw(k_region, SERVICE),
      k_signing = await hmacRaw(k_service, 'aws4_request'),
      signature = hexOf(await hmacRaw(k_signing, string_to_sign)),
      headers = new Headers()
    header_li.forEach(([k, v]) => {
      if (k !== 'host') headers.set(k, v)
    })
    headers.set(
      'authorization',
      'AWS4-HMAC-SHA256 Credential=' +
        access_key +
        '/' +
        scope +
        ', SignedHeaders=' +
        signed_headers +
        ', Signature=' +
        signature
    )
    const target = endpoint.replace(/\/+$/, '') + path + (query ? '?' + query : '')
    return fetch(target, {
      method,
      headers,
      body: body.length ? body : undefined
    })
  },
  probeHealth = async (health) => {
    try {
      return (await fetch(health)).ok
    } catch {
      return false
    }
  },
  waitReady = async (endpoint) => {
    const health = endpoint.replace(/\/+$/, '') + '/health'
    for (let i = 0; i < WAIT_LIMIT; ++i) {
      if (await probeHealth(health)) return
      await delay(WAIT_MS)
    }
    throw Error('RustFS 等待就绪超时: ' + endpoint)
  },
  main = async () => {
    const port = env.S3_PORT || '49000',
      endpoint = env.S3_ENDPOINT || 'http://127.0.0.1:' + port,
      region = env.S3_REGION || 'us-east-1',
      bucket = env.S3_BUCKET || 'srv',
      access_key = env.RUSTFS_ACCESS_KEY?.trim(),
      secret_key = env.RUSTFS_SECRET_KEY?.trim()
    if (!access_key || !secret_key) throw Error('缺少 RUSTFS_ACCESS_KEY 或 RUSTFS_SECRET_KEY')
    await waitReady(endpoint)
    const bucket_res = await signReq(
      endpoint,
      region,
      access_key,
      secret_key,
      'PUT',
      '/' + bucket,
      '',
      '',
      ''
    )
    if (!bucket_res.ok && bucket_res.status !== 409)
      throw Error('创建存储桶失败 HTTP ' + bucket_res.status)
    const cors_res = await signReq(
      endpoint,
      region,
      access_key,
      secret_key,
      'PUT',
      '/' + bucket,
      'cors=',
      CORS_XML,
      'application/xml'
    )
    if (!cors_res.ok) throw Error('设置存储桶 CORS 失败 HTTP ' + cors_res.status)
    console.log('RustFS 初始化完成: ' + bucket)
  }

await main()
