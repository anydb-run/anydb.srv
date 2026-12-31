import { expect, test } from 'bun:test'
import routeAnalyze, {
  ROUTE_ALL_PARAM_LI,
  ROUTE_METHOD,
  ROUTE_PARAM_LI,
  ROUTE_RESERVED_LI
} from '../routeAst.js'

test('oxc-parser extracts reserved and positional parameters in order', () => {
  const code = `
    export default async (query, title, uid, captcha, body = '') => [title, body]
    export const GET = (req, ip, limit) => [ip, limit]
  `,
    res = routeAnalyze(code, 'note/add.js')
  expect(res).toHaveLength(2)
  expect(res[0][ROUTE_METHOD]).toBe('POST')
  expect(res[0][ROUTE_RESERVED_LI]).toEqual(['query', 'uid', 'captcha'])
  expect(res[0][ROUTE_PARAM_LI]).toEqual(['title', 'body'])
  expect(res[0][ROUTE_ALL_PARAM_LI]).toEqual([
    'query',
    'title',
    'uid',
    'captcha',
    'body'
  ])
  expect(res[1][ROUTE_METHOD]).toBe('GET')
  expect(res[1][ROUTE_RESERVED_LI]).toEqual(['req', 'ip'])
  expect(res[1][ROUTE_PARAM_LI]).toEqual(['limit'])
})

test('routeAnalyze supports identifier-bound handlers and rejects object destructuring', () => {
  const bound = `
    const handler = (device_id, name) => [device_id, name]
    export default handler
  `,
    res = routeAnalyze(bound, 'ok.js')
  expect(res[0][ROUTE_RESERVED_LI]).toEqual(['device_id'])
  expect(res[0][ROUTE_PARAM_LI]).toEqual(['name'])

  expect(() => routeAnalyze('export default ({ a }) => a', 'bad.js')).toThrow(
    'flat positional parameters'
  )
})
