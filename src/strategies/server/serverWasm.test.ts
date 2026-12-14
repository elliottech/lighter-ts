import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { verifySignerFiles } from './serverWasm'

const mocks = vi.hoisted(() => ({ readFile: vi.fn() }))

vi.mock('node:fs/promises', () => ({ readFile: mocks.readFile }))

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

const wasm = Buffer.from('\0asm signer')
const runtime = Buffer.from('globalThis.Go = class {}')
const manifest = { protocol: 2, sha256: sha256(wasm), runtimeSha256: sha256(runtime) }

const tampered = (data: Buffer) => {
  const copy = Buffer.from(data)
  const last = copy.length - 1
  copy.writeUInt8(copy.readUInt8(last) ^ 1, last)
  return copy
}

describe('verifySignerFiles', () => {
  it('rejects a wasm that does not match the manifest', () => {
    expect(() => verifySignerFiles(tampered(wasm), runtime, manifest)).toThrow(
      'main.wasm does not match the sha256 in main.manifest.json',
    )
  })

  it('rejects a wasm_exec.js that does not match the manifest', () => {
    expect(() => verifySignerFiles(wasm, tampered(runtime), manifest)).toThrow(
      'wasm_exec.js does not match the runtimeSha256 in main.manifest.json',
    )
  })

  it('rejects another signer protocol', () => {
    expect(() => verifySignerFiles(wasm, runtime, { ...manifest, protocol: 3 })).toThrow(
      'Signer wasm protocol 3 is not supported, expected 2',
    )
  })
})

describe('main.manifest.json', () => {
  it('pins a signer that knows ECDSA keys, so it verifies commands signed by one', () => {
    const { exports } = JSON.parse(
      readFileSync(join(import.meta.dirname, 'web-wasm', 'main.manifest.json'), 'utf8'),
    ) as {
      exports: string[]
    }
    expect(exports).toContain('_createECDSAClient')
  })
})
