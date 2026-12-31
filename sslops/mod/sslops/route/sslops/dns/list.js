import { dnsAccountList } from '../../../src/dns.js'

export const GET = (query, schema, uid) => dnsAccountList(query, schema, uid)
export default (query, schema, uid) => dnsAccountList(query, schema, uid)
