import { siteSmtpAdd } from '../../../src/service.js'

export default (
  query,
  base_schema,
  uid,
  env_id,
  site_id,
  host,
  port,
  tls,
  account,
  pass,
  sender,
  sender_name,
  priority,
  enabled
) =>
  siteSmtpAdd(
    query,
    base_schema,
    uid,
    env_id,
    site_id,
    host,
    port,
    tls,
    account,
    pass,
    sender,
    sender_name,
    priority,
    enabled
  )
