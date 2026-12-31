import { expect, test } from 'bun:test'
import { pgUrlParse, secretMask } from '../pgUrl.js'
import deployCf, {
  CF_OPT_ENV,
  CF_OPT_REQUEST,
  CF_OPT_SECRET_LI,
  CF_OPT_WORKER_BLOB
} from '../index.js'

test('pgUrlParse enforces sslmode=require and secretMask hides credentials', () => {
  const parsed = pgUrlParse('postgresql://u:p@db.example.com:5432/app?sslmode=require', true)
  expect(parsed).toEqual(['db.example.com', 5432, 'app', 'u', 'p', true])
  expect(() => pgUrlParse('postgresql://u:p@db.example.com/app?foo=bar')).toThrow()
  const masked = secretMask('postgresql://admin:s3cr3t@host/db Bearer abc.def')
  expect(masked).not.toContain('s3cr3t')
  expect(masked).not.toContain('abc.def')
  expect(masked).toContain('***')
})

test('deployCf creates Hyperdrive, inherits bindings, and uploads Worker without wrangler', async () => {
  const call_li = [],
    mockFetch = async (url, init = {}) => {
      const path = url.replace('https://api.cloudflare.com/client/v4/accounts/acc1', ''),
        method = init.method || 'GET'
      call_li.push([method, path, init.body])
      if (path.endsWith('/settings'))
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              bindings: [{ name: 'OTHER_SECRET', type: 'secret_text' }]
            }
          }),
          { status: 200 }
        )
      if (path.startsWith('/hyperdrive/configs?'))
        return new Response(
          JSON.stringify({
            success: true,
            result: [],
            result_info: { total_count: 0 }
          }),
          { status: 200 }
        )
      if (path === '/hyperdrive/configs' && method === 'POST')
        return new Response(JSON.stringify({ success: true, result: { id: 'hd-123' } }), {
          status: 200
        })
      return new Response(JSON.stringify({ success: true, result: {} }), {
        status: 200
      })
    },
    res = await deployCf(
      '/tmp',
      'demo-worker',
      'https://api.example.com',
      'postgresql://u:p@db.example.com:5432/app?sslmode=require',
      [
        [
          CF_OPT_ENV,
          {
            CLOUDFLARE_ACCOUNT_ID: 'acc1',
            CLOUDFLARE_API_TOKEN: 'tok1',
            PG_CACHE: '1'
          }
        ],
        [CF_OPT_REQUEST, mockFetch],
        [CF_OPT_WORKER_BLOB, new Blob(['export default { fetch: () => new Response("ok") }'])]
      ]
    )
  expect(res).toEqual(['demo-worker', 'hd-123'])
  const hd_post = call_li.find(([m, p]) => m === 'POST' && p === '/hyperdrive/configs')
  expect(JSON.parse(hd_post[2]).caching.disabled).toBe(false)
  const put = call_li.find(([m, p]) => m === 'PUT' && p === '/workers/scripts/demo-worker'),
    meta = JSON.parse(put[2].get('metadata'))
  expect(meta.bindings).toContainEqual({
    type: 'inherit',
    name: 'OTHER_SECRET'
  })
  expect(meta.bindings).toContainEqual({
    type: 'hyperdrive',
    name: 'PG',
    id: 'hd-123'
  })
  expect(meta.bindings).toContainEqual({
    type: 'plain_text',
    name: 'SRV_API',
    text: 'https://api.example.com'
  })
})

test('deployCf overrides inherited binding with secret_text when CF_OPT_SECRET_LI is passed', async () => {
  let put_body
  const mockFetch = async (url, init = {}) => {
      const path = url.replace('https://api.cloudflare.com/client/v4/accounts/acc1', ''),
        method = init.method || 'GET'
      if (path.endsWith('/settings'))
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              bindings: [
                { name: 'MAIL_TEST_TO', type: 'secret_text' },
                { name: 'KEEP_ME', type: 'secret_text' }
              ]
            }
          }),
          { status: 200 }
        )
      if (path.startsWith('/hyperdrive/configs?'))
        return new Response(
          JSON.stringify({ success: true, result: [], result_info: { total_count: 0 } }),
          { status: 200 }
        )
      if (path === '/hyperdrive/configs' && method === 'POST')
        return new Response(JSON.stringify({ success: true, result: { id: 'hd-9' } }), {
          status: 200
        })
      if (method === 'PUT') put_body = init.body
      return new Response(JSON.stringify({ success: true, result: {} }), { status: 200 })
    },
    res = await deployCf(
      '/tmp',
      'mail-worker',
      'https://api.example.com',
      'postgresql://u:p@db.example.com:5432/app?sslmode=require',
      [
        [CF_OPT_ENV, { CLOUDFLARE_ACCOUNT_ID: 'acc1', CLOUDFLARE_API_TOKEN: 'tok1' }],
        [CF_OPT_REQUEST, mockFetch],
        [CF_OPT_WORKER_BLOB, new Blob(['export default { fetch: () => new Response("ok") }'])],
        [CF_OPT_SECRET_LI, [['MAIL_TEST_TO', 'a@example.test,b@example.test']]]
      ]
    )
  expect(res).toEqual(['mail-worker', 'hd-9'])
  const meta = JSON.parse(put_body.get('metadata'))
  expect(meta.bindings).toContainEqual({ type: 'inherit', name: 'KEEP_ME' })
  expect(meta.bindings.filter((b) => b.name === 'MAIL_TEST_TO')).toEqual([
    { type: 'secret_text', name: 'MAIL_TEST_TO', text: 'a@example.test,b@example.test' }
  ])
})
