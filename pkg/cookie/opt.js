// Numeric option keys and SameSite constants for @anydb.run/cookie.

export const COOKIE_HTTP_ONLY = 0,
  COOKIE_SAME_SITE = 1,
  COOKIE_SECURE = 2,
  COOKIE_PARTITIONED = 3,
  COOKIE_PATH = 4,
  COOKIE_DOMAIN = 5,
  COOKIE_MAX_AGE = 6,
  SAME_SITE_LAX = 'Lax',
  SAME_SITE_STRICT = 'Strict',
  SAME_SITE_NONE = 'None',
  COOKIE_DEF = [[COOKIE_HTTP_ONLY], [COOKIE_SAME_SITE, SAME_SITE_LAX], [COOKIE_PATH, '/']]
