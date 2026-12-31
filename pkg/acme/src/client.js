// Pure WebCrypto ACME v2 directory, account, order, challenge, and certificate client.
import { dns01Val, jwsSign } from './jws.js'

const BAD_NONCE_TYPE = 'urn:ietf:params:acme:error:badNonce',
  ACME_FREESSL_DIR = 'https://acme.litessl.com/acme/v2/directory'

export const assertHttpsUrl = (raw_url, label = 'ACME URL') => {
  let parsed
  try {
    parsed = new URL(String(raw_url ?? ''))
  } catch {
    throw Error('Invalid ' + label)
  }
  if (parsed.protocol !== 'https:') throw Error(label + ' must use https://')
  return String(raw_url)
}

const postOnce = async (
    crypto_key,
    kid,
    url,
    nonce,
    payload,
    accept = 'application/json',
    fetch_impl = fetch
  ) => {
    assertHttpsUrl(url, 'ACME endpoint')
    const body = await jwsSign(crypto_key, kid, url, nonce, payload),
      res = await fetch_impl(url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
        headers: {
          'content-type': 'application/jose+json',
          accept
        },
        body
      }),
      next_nonce = res.headers.get('replay-nonce') ?? '',
      loc = res.headers.get('location') ?? '',
      text = await res.text()
    return [res.ok, res.status, text, loc, next_nonce]
  },
  acmeNonce = async (nonce_url, fetch_impl = fetch) => {
    assertHttpsUrl(nonce_url, 'ACME newNonce URL')
    const res = await fetch_impl(nonce_url, {
        method: 'HEAD',
        redirect: 'manual',
        signal: AbortSignal.timeout(8000)
      }),
      nonce = res.headers.get('replay-nonce')
    if (!nonce) throw Error('ACME newNonce returned empty replay-nonce')
    return nonce
  },
  acmePostRaw = async (
    crypto_key,
    kid,
    nonce_url,
    url,
    payload,
    init_nonce = '',
    accept = 'application/json',
    fetch_impl = fetch
  ) => {
    if (kid) assertHttpsUrl(kid, 'ACME account URL')
    assertHttpsUrl(nonce_url, 'ACME newNonce URL')
    assertHttpsUrl(url, 'ACME endpoint')
    const nonce = init_nonce || (await acmeNonce(nonce_url, fetch_impl))
    let [ok, status, text, loc, next_nonce] = await postOnce(
      crypto_key,
      kid,
      url,
      nonce,
      payload,
      accept,
      fetch_impl
    )
    if (!ok && text.includes(BAD_NONCE_TYPE)) {
      const retry_nonce = next_nonce || (await acmeNonce(nonce_url, fetch_impl))
      ;[ok, status, text, loc, next_nonce] = await postOnce(
        crypto_key,
        kid,
        url,
        retry_nonce,
        payload,
        accept,
        fetch_impl
      )
    }
    if (!ok) throw Error('ACME POST failed (' + status + ')')
    const data = accept.includes('json') ? JSON.parse(text || '{}') : text
    return [data, loc, next_nonce]
  },
  acmePost = (
    ctx,
    url,
    payload,
    init_nonce = '',
    accept = 'application/json',
    fetch_impl = fetch
  ) =>
    acmePostRaw(
      ctx[CTX_KEY],
      ctx[CTX_KID],
      ctx[CTX_NONCE_URL],
      url,
      payload,
      init_nonce,
      accept,
      fetch_impl
    )

export const CTX_KEY = 0,
  CTX_THUMB = 1,
  CTX_KID = 2,
  CTX_NONCE_URL = 3,
  CTX_ORDER_URL = 4,
  DIR_NONCE = 0,
  DIR_ORDER = 1,
  DIR_ACCOUNT = 2,
  DIR_REVOKE = 3,
  acmeDirAll = async (dir_url = ACME_FREESSL_DIR, fetch_impl = fetch) => {
    assertHttpsUrl(dir_url, 'ACME directory URL')
    const res = await fetch_impl(dir_url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(8000)
    })
    if (!res.ok) throw Error('ACME directory failed: ' + res.status)
    const { newNonce, newOrder, newAccount = '', revokeCert = '' } = await res.json()
    if (typeof newNonce !== 'string' || !newNonce || typeof newOrder !== 'string' || !newOrder)
      throw Error('ACME directory missing endpoint')
    assertHttpsUrl(newNonce, 'ACME newNonce URL')
    assertHttpsUrl(newOrder, 'ACME newOrder URL')
    if (newAccount) assertHttpsUrl(newAccount, 'ACME newAccount URL')
    if (revokeCert) assertHttpsUrl(revokeCert, 'ACME revokeCert URL')
    return [newNonce, newOrder, newAccount, revokeCert]
  },
  acmeDir = async (dir_url = ACME_FREESSL_DIR, fetch_impl = fetch) => {
    const [newNonce, newOrder] = await acmeDirAll(dir_url, fetch_impl)
    return [newNonce, newOrder]
  },
  acmeAccountCreate = async (
    acct_key,
    new_account_url,
    new_nonce_url,
    contact_li = [],
    terms_agreed = true,
    fetch_impl = fetch
  ) => {
    const payload = { termsOfServiceAgreed: terms_agreed }
    if (contact_li.length) payload.contact = contact_li
    const [data, loc, next_nonce] = await acmePostRaw(
      acct_key,
      '',
      new_nonce_url,
      new_account_url,
      payload,
      '',
      'application/json',
      fetch_impl
    )
    if (!loc) throw Error('ACME newAccount missing location')
    assertHttpsUrl(loc, 'ACME account URL')
    return [loc, data.status ?? '', next_nonce]
  },
  acmeOrderCreate = async (ctx, domain_li, fetch_impl = fetch) => {
    const [order, order_url, n1] = await acmePost(
        ctx,
        ctx[CTX_ORDER_URL],
        { identifiers: domain_li.map((value) => ({ type: 'dns', value })) },
        '',
        'application/json',
        fetch_impl
      ),
      { authorizations = [], finalize } = order,
      challenge_li = []
    if (!order_url || !finalize) throw Error('Incomplete ACME order')
    assertHttpsUrl(order_url, 'ACME order URL')
    assertHttpsUrl(finalize, 'ACME finalize URL')
    let nonce = n1
    for (const authz_url of authorizations) {
      assertHttpsUrl(authz_url, 'ACME authz URL')
      const [authz, , n2] = await acmePost(
        ctx,
        authz_url,
        null,
        nonce,
        'application/json',
        fetch_impl
      )
      nonce = n2
      if (authz.status === 'valid') continue
      if (authz.status !== 'pending')
        throw Error('ACME authz in unexpected status: ' + String(authz.status ?? ''))
      const chal = (authz.challenges ?? []).find((item) => item.type === 'dns-01')
      if (!chal?.url || !chal.token) throw Error('ACME authz missing dns-01 challenge')
      assertHttpsUrl(chal.url, 'ACME challenge URL')
      challenge_li.push([chal.url, await dns01Val(chal.token, ctx[CTX_THUMB])])
    }
    return [order_url, finalize, challenge_li]
  },
  acmeChallengeTrigger = async (ctx, challenge_url_li, fetch_impl = fetch) => {
    let nonce = ''
    for (const url of challenge_url_li) {
      const [, , next_nonce] = await acmePost(ctx, url, {}, nonce, 'application/json', fetch_impl)
      nonce = next_nonce
    }
  },
  acmeOrderGet = async (ctx, order_url, fetch_impl = fetch) => {
    const [order] = await acmePost(ctx, order_url, null, '', 'application/json', fetch_impl),
      { status, finalize, certificate } = order
    if (finalize) assertHttpsUrl(finalize, 'ACME finalize URL')
    if (certificate) assertHttpsUrl(certificate, 'ACME certificate URL')
    return [status ?? '', finalize ?? '', certificate ?? '']
  },
  acmeOrderFinalize = async (ctx, finalize_url, csr_b64u, fetch_impl = fetch) => {
    const [order] = await acmePost(
        ctx,
        finalize_url,
        { csr: csr_b64u },
        '',
        'application/json',
        fetch_impl
      ),
      { status, certificate } = order
    if (certificate) assertHttpsUrl(certificate, 'ACME certificate URL')
    return [status ?? '', certificate ?? '']
  },
  acmeCertDownload = async (ctx, cert_url, fetch_impl = fetch) => {
    const [pem] = await acmePost(
      ctx,
      cert_url,
      null,
      '',
      'application/pem-certificate-chain',
      fetch_impl
    )
    return pem
  }
