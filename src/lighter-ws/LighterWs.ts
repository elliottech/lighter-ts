import { joinBaseUrl } from '../utils/joinBaseUrl'
import type { LighterWsInterface, LighterWsContructorParams } from './types/LighterWs'
import type { SendWsMessage } from './types/SendWsMessage'
import { decodeWsMessage } from './utils/decodeWsMessage'
import { transformWsMessage } from './utils/transformWsMessage'

export const WS_CONNECT_TIMEOUT_MS = 10_000

class LighterWs implements LighterWsInterface {
  private webSocket: WebSocket | null = null

  constructor(params: LighterWsContructorParams) {
    const readonlyParam = params.readonly === false ? '' : '&readonly=true'
    const webSocket = new WebSocket(
      joinBaseUrl(
        params.baseUrl,
        '',
        `encoding=${params.encoding}${readonlyParam}` +
          (params.auth ? `&auth=${params.auth.token}` : '') +
          (params.server ? `&server=${params.server}` : params.auth ? '&server=auth' : ''),
      ),
    )
    this.webSocket = webSocket
    if (params.encoding === 'msgpack') {
      this.webSocket.binaryType = 'arraybuffer'
    }
    let opened = false
    const giveUp = () => {
      clearTimeout(connectTimeout)
      this.close()
      params.onClose?.()
    }
    // A socket can stay CONNECTING with no event (e.g. a network switch on
    // mobile), which would block every reconnect until the app restarts.
    const connectTimeout = setTimeout(() => {
      params.onError?.(new Error('Websocket connect timed out'), { type: 'ws_connect_timeout' })
      giveUp()
    }, WS_CONNECT_TIMEOUT_MS)
    this.webSocket.onopen = () => {
      opened = true
      clearTimeout(connectTimeout)
      params.onOpen?.(this)
    }
    this.webSocket.onclose = () => {
      clearTimeout(connectTimeout)
      params.onClose?.()
    }
    // Node's WebSocket reports a rejected handshake (e.g. a revoked auth token)
    // with `error` only and never fires `close`.
    this.webSocket.onerror = () => {
      if (opened) return
      giveUp()
    }
    this.webSocket.onmessage = (e) => {
      // oxlint-disable-next-line typescript/no-unsafe-assignment -- WebSocket payload decoding is intentionally dynamic.
      const decodedWsMessage = decodeWsMessage(e, params.encoding)

      if (decodedWsMessage === null) {
        // We get messages from ws that are null in groups of 3, this is to prevent spamming
        return
      }

      let data
      try {
        data = transformWsMessage(decodedWsMessage)
      } catch (e) {
        if (params.onError)
          params.onError(e, {
            type: 'transform_ws_message',
          })
        return
      }
      params.onMessage?.(data, this)
    }
  }

  // The browser fires `close` only after the closing handshake, which on a dead
  // connection can land after a replacement socket has opened. Detach first so
  // a closed socket can no longer reach the caller's handlers.
  close() {
    const webSocket = this.webSocket
    if (!webSocket) return
    webSocket.onopen = null
    webSocket.onclose = null
    webSocket.onmessage = null
    webSocket.onerror = null
    webSocket.close()
  }
  sendMessage(message: SendWsMessage): void {
    if (message.type === 'jsonapi/sendtx') {
      const { id, tx_type, tx_info } = message.data
      this.webSocket?.send(
        `{"type":"jsonapi/sendtx","data":{"id":${JSON.stringify(id)},"tx_type":${JSON.stringify(tx_type)},"tx_info":${tx_info}}}`,
      )
      return
    }
    this.webSocket?.send(JSON.stringify(message))
  }
  isOpen(): boolean {
    return this.webSocket?.readyState === WebSocket.OPEN
  }
}

export default LighterWs
