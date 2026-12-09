/// <reference types="vite/client" />

//
interface ImportMetaEnv {}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
declare module '*.svg' {
  const content: string
  export default content
}

declare module '*.svg?raw' {
  const content: string
  export default content
}
declare module '*.gif' {
  const content: string
  export default content
}
declare module '*.jpg' {
  const content: string
  export default content
}
declare module '*.jpeg' {
  const content: string
  export default content
}
declare module '*.png' {
  const content: string
  export default content
}

type WasmError = import('lighter-ts').WasmError
type LighterWasmExports = import('lighter-ts').WasmExports

declare class Go {
  importObject: WebAssembly.Imports
  run(instance: WebAssembly.Instance): void
}

interface Window extends LighterWasmExports {
  ethereum: {
    request(args: { method: 'eth_requestAccounts' }): Promise<string[]>
    request(args: { method: 'personal_sign'; params: [string, string] }): Promise<string>
  }
  Go: typeof Go
}
