// Cross-runtime captcha WASM instance helper for stateless multi-node replay.
import { FIELD_SIZE, ID_SIZE, MIN_ELAPSED_MS, TTL_MS } from '../runtime/rule.js'

const ENTROPY_SIZE = 32,
  seedsOf = (entropy) => {
    const view = new DataView(entropy.buffer, entropy.byteOffset, ENTROPY_SIZE)
    return [
      view.getBigUint64(0, true),
      view.getBigUint64(8, true),
      view.getBigUint64(16, true),
      view.getBigUint64(24, true)
    ]
  },
  wasmInstantiate = async (source) => {
    if (source instanceof WebAssembly.Module) return new WebAssembly.Instance(source, {})
    if (source instanceof ArrayBuffer || source instanceof Uint8Array)
      return new WebAssembly.Instance(new WebAssembly.Module(source), {})
    const url = new URL('../runtime/captcha.wasm', import.meta.url),
      res = await fetch(url)
    return (await WebAssembly.instantiateStreaming(res, {})).instance
  }

export const wasmCreate = async (source) => {
  const instance = await wasmInstantiate(source),
    wasm = instance.exports
  wasm.__start()
  const challengeBuild = () => {
      const id = crypto.getRandomValues(new Uint8Array(ID_SIZE)),
        entropy = crypto.getRandomValues(new Uint8Array(ENTROPY_SIZE)),
        ticket = wasm.issue(...seedsOf(entropy)),
        packet = new Uint8Array(ID_SIZE + FIELD_SIZE),
        ptr = wasm.take_field(ticket)
      packet.set(id, 0)
      packet.set(new Uint8Array(wasm.memory.buffer, ptr, FIELD_SIZE), ID_SIZE)
      return [id, entropy, packet]
    },
    answerVerify = (id, entropy, packet, elapsed_ms) => {
      if (elapsed_ms < MIN_ELAPSED_MS || elapsed_ms >= TTL_MS) return false
      for (let i = 0; i < ID_SIZE; ++i) {
        if (packet[i] !== id[i]) return false
      }
      const ticket = wasm.issue(...seedsOf(entropy)),
        ptr = wasm.answer_buf()
      new Uint8Array(wasm.memory.buffer, ptr, packet.length).set(packet)
      return Boolean(wasm.verify(ticket, packet.length, Math.trunc(elapsed_ms)))
    }
  return [challengeBuild, answerVerify]
}
