// Local Bun/Node WASM byte loader replaced at Worker build time by @anydb.run/cli.
const wasmBytesLoad = async () => {
  const { readFile } = await import('node:fs/promises')
  return readFile(new URL('../runtime/captcha.wasm', import.meta.url))
}

export default wasmBytesLoad
