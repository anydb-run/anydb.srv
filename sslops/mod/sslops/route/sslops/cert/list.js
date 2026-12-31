import { certList } from '../../../src/cert.js'

export const GET = (query, schema, uid) => certList(query, schema, uid)
export default (query, schema, uid) => certList(query, schema, uid)
