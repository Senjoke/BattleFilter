import { computed, ref } from 'vue'
import { runtimeConfig } from '../config/runtime'

export interface AuctionCommand {
  requestId: string
  action: string
  sessionId: number | null
  roundId: string | null
  expectedVersion: string
  payload: Record<string, unknown>
}

const createRequestId = () => {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 15) | 64
  bytes[8] = (bytes[8]! & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function useAuctionSocket(options: {
  role: 'admin' | 'captain'
  onState: (state: any) => void
  onUnauthorized: () => void
}) {
  const connected = ref(false)
  const pending = ref(false)
  const notice = ref('正在连接拍卖服务')
  const state = ref<any>(null)
  const requiredVersion = ref('0')
  const busy = computed(() => pending.value || BigInt(state.value?.stateVersion || '0') < BigInt(requiredVersion.value))
  const canOperate = computed(() => connected.value && !busy.value)
  let socket: WebSocket | null = null
  let active = false
  let generation = 0
  let attempts = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let requestTimer: ReturnType<typeof setTimeout> | undefined
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let lastMessage = 0
  let pendingCommand: AuctionCommand | null = null
  let complete: ((result: any) => void) | null = null
  let reject: ((error: Error) => void) | null = null
  let storageKey = ''

  const token = () => localStorage.getItem(options.role === 'admin' ? 'token' : 'auctionCaptainToken') || ''
  const persist = () => {
    if (!storageKey) return
    if (pendingCommand) sessionStorage.setItem(storageKey, JSON.stringify(pendingCommand))
    else sessionStorage.removeItem(storageKey)
  }
  const send = (message: unknown) => {
    if (socket?.readyState !== WebSocket.OPEN) throw new Error('拍卖连接已断开，请等待恢复')
    socket.send(JSON.stringify(message))
  }
  const timeout = () => {
    clearTimeout(requestTimer)
    requestTimer = setTimeout(() => {
      connected.value = false
      notice.value = '操作结果待确认，正在重连核对'
      socket?.close()
    }, 10000)
  }
  const finish = (message: any) => {
    if (message.requestId !== pendingCommand?.requestId) return
    clearTimeout(requestTimer)
    if (message.stateVersion && BigInt(message.stateVersion) > BigInt(requiredVersion.value)) requiredVersion.value = message.stateVersion
    pendingCommand = null
    pending.value = false
    persist()
    notice.value = message.message || '已同步'
    const resolve = complete
    complete = null
    reject = null
    resolve?.(message)
  }
  const acceptState = (next: any) => {
    if (!next || !/^\d+$/.test(next.stateVersion)) return
    if (state.value && BigInt(next.stateVersion) < BigInt(state.value.stateVersion)) return
    state.value = next
    options.onState(next)
  }
  const connect = () => {
    if (!active) return
    const currentGeneration = ++generation
    const authToken = token()
    if (!authToken) { active = false; options.onUnauthorized(); return }
    const url = new URL(runtimeConfig.apiBaseUrl.replace(/\/$/, '') + '/auction/ws', window.location.origin)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    socket = new WebSocket(url)
    const ws = socket
    let authenticated = false
    const authTimeout = setTimeout(() => ws.close(), 10000)
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: authToken, tenantId: runtimeConfig.tenantId }))
    ws.onmessage = event => {
      if (currentGeneration !== generation || !active) return
      lastMessage = Date.now()
      let message: any
      try { message = JSON.parse(event.data) } catch { ws.close(); return }
      if (message.type === 'state') {
        acceptState(message.data)
        if (!authenticated) {
          authenticated = true
          clearTimeout(authTimeout)
          attempts = 0
          connected.value = true
          notice.value = pendingCommand ? '正在核对上次操作结果' : '实时连接正常'
          if (pendingCommand) { send({ type: 'receipt', command: pendingCommand }); timeout() }
        }
      } else if (message.type === 'ack') {
        finish(message)
      } else if (message.type === 'error') {
        notice.value = message.message
        if (message.code === 401 || (!authenticated && message.code === 403)) {
          active = false
          connected.value = false
          pendingCommand = null
          pending.value = false
          persist()
          reject?.(new Error(message.message))
          complete = null
          reject = null
          options.onUnauthorized()
          ws.close()
        } else if (message.code !== 503 && message.requestId) finish({ ...message, success: false })
        else if (message.code === 503) { connected.value = false; ws.close() }
      }
    }
    ws.onerror = () => { notice.value = '拍卖连接异常，正在重连' }
    ws.onclose = () => {
      clearTimeout(authTimeout)
      if (currentGeneration !== generation) return
      connected.value = false
      clearTimeout(requestTimer)
      if (pendingCommand) {
        notice.value = '操作结果待确认，重连后自动核对'
        reject?.(new Error(notice.value))
        complete = null
        reject = null
      } else notice.value = '连接已断开，正在重连'
      if (active) reconnectTimer = setTimeout(connect, Math.min(1000 * 2 ** attempts++, 10000))
    }
  }
  const start = () => {
    if (active) return
    active = true
    // A browser-tab receipt belongs to this login, not to another captain on the same site.
    storageKey = `auctionPending:${runtimeConfig.tenantId}:${options.role}:${token().slice(-24)}`
    try {
      pendingCommand = JSON.parse(sessionStorage.getItem(storageKey) || 'null')
      pending.value = Boolean(pendingCommand)
    } catch { pendingCommand = null; pending.value = false }
    lastMessage = Date.now()
    heartbeat = setInterval(() => {
      if (socket?.readyState !== WebSocket.OPEN) return
      if (Date.now() - lastMessage > 30000) { connected.value = false; socket.close(); return }
      send({ type: 'ping' })
    }, 10000)
    connect()
  }
  const stop = () => {
    active = false
    generation++
    clearTimeout(reconnectTimer)
    clearTimeout(requestTimer)
    clearInterval(heartbeat)
    connected.value = false
    socket?.close()
    socket = null
    reject?.(new Error('已离开拍卖页面；未确认操作将在下次进入时核对'))
    complete = null
    reject = null
  }
  const prepare = (action: string, payload: Record<string, unknown> = {}): AuctionCommand => {
    if (!canOperate.value || !state.value) throw new Error('请等待拍卖状态同步完成')
    return { requestId: createRequestId(), action, sessionId: state.value.session?.id ?? null,
      roundId: state.value.currentRoundId ?? null, expectedVersion: state.value.stateVersion, payload: { ...payload } }
  }
  const execute = (command: AuctionCommand): Promise<any> => {
    if (!canOperate.value) return Promise.reject(new Error('连接未就绪或上次操作尚未确认'))
    pendingCommand = command
    pending.value = true
    return new Promise((resolve, rejectPromise) => {
      complete = resolve
      reject = rejectPromise
      try { persist(); send({ type: 'command', command }); timeout() }
      catch (error) {
        pendingCommand = null
        pending.value = false
        persist()
        complete = null
        reject = null
        rejectPromise(error)
      }
    })
  }
  const sync = (teamCount?: number) => {
    if (connected.value) send({ type: 'sync', teamCount })
    else if (!active) start()
  }
  return { connected, busy, canOperate, notice, start, stop, sync, prepare, execute }
}
