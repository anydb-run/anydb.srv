import { captchaVerify } from '../../src/guard.js'
import { wasmCreate } from '../../src/wasm.js'
import wasmBytesLoad from '../../src/wasmBytes.js'

let verifier_promise

const verifierGet = () =>
  (verifier_promise ??= (async () => {
    const [, verify] = await wasmCreate(await wasmBytesLoad())
    return verify
  })())

export default async (query, schema, device_id, req) =>
  captchaVerify(query, schema, device_id, req, await verifierGet())
