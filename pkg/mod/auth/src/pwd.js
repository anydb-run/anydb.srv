// Pure WebCrypto PBKDF2-SHA256 password hashing compatible with Workers and Bun.
const ENC = new TextEncoder(),
  SALT_LEN = 16,
  HASH_LEN = 32,
  ITERATIONS = 100000,
  derive = async (password, salt) => {
    const key = await crypto.subtle.importKey('raw', ENC.encode(password), 'PBKDF2', false, [
      'deriveBits'
    ])
    return new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: 'PBKDF2',
          salt,
          iterations: ITERATIONS,
          hash: 'SHA-256'
        },
        key,
        HASH_LEN * 8
      )
    )
  }

export const pwdHash = async (password) => {
    const salt = crypto.getRandomValues(new Uint8Array(SALT_LEN)),
      digest = await derive(password, salt),
      out = new Uint8Array(SALT_LEN + HASH_LEN)
    out.set(salt, 0)
    out.set(digest, SALT_LEN)
    return out
  },
  pwdVerify = async (password, stored) => {
    if (!stored || stored.length !== SALT_LEN + HASH_LEN) return false
    const salt = stored.subarray(0, SALT_LEN),
      expected = stored.subarray(SALT_LEN),
      actual = await derive(password, salt)
    let diff = 0
    for (let i = 0; i < HASH_LEN; ++i) diff |= actual[i] ^ expected[i]
    return diff === 0
  }
