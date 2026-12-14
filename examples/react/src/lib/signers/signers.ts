import { createWasmSigners, type Signers } from 'lighter-ts'
import { processWasmCall, processWasmError, waitForWasm } from './utils'

export const signers: Signers = createWasmSigners({
  getWasm: () => window,
  processWasmCall,
  processWasmError,
  waitForWasm,
})
