// PostgreSQL connection string lookup helper shared by migrate, host, and deploy.
export const pgUrlResolve = (env_obj = process.env) => {
  const raw = (env_obj?.SITE_PG_URL || env_obj?.PG_URL || '').trim()
  if (!raw) throw Error('Missing SITE_PG_URL or PG_URL (set in conf/dev.js or env)')
  return raw
}
