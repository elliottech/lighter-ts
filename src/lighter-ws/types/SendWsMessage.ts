export type SendWsPingMessage = {
  type: 'ping'
}

export type SendWsPongMessage = {
  type: 'pong'
}

export type SendWsSubscribeMessage = {
  type: 'subscribe'
  channel: string
  auth?: string
  flushInterval?: string
}

export type SendWsUnsubscribeMessage = {
  type: 'unsubscribe'
  channel: string
}

export type SendWsAgentMessage = {
  type: 'jsonapi/agent'
  channel: string
  auth: string
  data: { id: string; question: string }
}

export type SendWsTransactionMessage = {
  type: 'jsonapi/sendtx'
  data: {
    id: string
    tx_type: number
    // Raw signed JSON object string embedded verbatim so int64 IDs above MAX_SAFE_INTEGER aren't rounded.
    tx_info: string
  }
}

export type SendWsBatchTransactionMessage = {
  type: 'jsonapi/sendtxbatch'
  data: {
    id: string
    tx_types: string
    tx_infos: string
  }
}

export type SendWsMessage =
  | SendWsPingMessage
  | SendWsPongMessage
  | SendWsSubscribeMessage
  | SendWsUnsubscribeMessage
  | SendWsAgentMessage
  | SendWsTransactionMessage
  | SendWsBatchTransactionMessage
