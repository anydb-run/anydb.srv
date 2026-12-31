import { logoGet } from '../../src/service.js'

export const GET = (query, schema, uid) => logoGet(query, schema, uid)
export default (query, schema, uid) => logoGet(query, schema, uid)
