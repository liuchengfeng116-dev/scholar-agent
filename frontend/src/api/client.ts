const TOKEN_KEY = 'scholar_token'

export function getToken(): string {
  return localStorage.getItem(TOKEN_KEY) || ''
}

export function setToken(token: string): void {
  if (token) localStorage.setItem(TOKEN_KEY, token)
  else localStorage.removeItem(TOKEN_KEY)
}

export function withAuthToken(url: string): string {
  if (!url) return ''
  const t = getToken()
  if (!t) return url
  const sep = url.includes('?') ? '&' : '?'
  return `${url}${sep}token=${encodeURIComponent(t)}`
}

export async function api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  const token = getToken()
  if (token) headers.set('Authorization', `Bearer ${token}`)
  if (!(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }

  const resp = await fetch(`/api${path}`, { ...init, headers })
  if (resp.status === 401) {
    setToken('')
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('scholar:unauthorized'))
    }
    throw new Error('登录状态已过期，请重新登录')
  }
  if (!resp.ok) {
    let msg = `请求失败 (${resp.status})`
    try {
      const data = await resp.json()
      if (typeof data.detail === 'string' && data.detail.trim()) {
        msg = data.detail
      } else if (Array.isArray(data.detail)) {
        const parts = data.detail
          .map((item: { msg?: string; loc?: Array<string | number> }) => {
            const loc = Array.isArray(item.loc) ? item.loc.slice(1).join('.') : ''
            return loc ? `${loc}: ${item.msg || ''}` : item.msg || ''
          })
          .filter(Boolean)
        if (parts.length) msg = parts.join('；')
      } else if (typeof data.message === 'string' && data.message.trim()) {
        msg = data.message
      }
    } catch {
      /* ignore */
    }
    throw new Error(msg)
  }
  const ct = resp.headers.get('content-type') || ''
  if (ct.includes('application/json')) {
    return (await resp.json()) as T
  }
  return (await resp.text()) as unknown as T
}

export type ChatMode = 'fast' | 'deep' | 'compare'

export async function streamChat(
  body: {
    query: string
    conversation_id?: number | null
    paper_ids?: number[]
    mode?: ChatMode
    use_memory?: boolean
    anchor_context?: {
      paper_id?: number
      paper_title?: string
      page?: number
      bbox?: number[]
      section_path?: string
      text: string
    } | null
  },
  onEvent: (ev: Record<string, unknown>) => void,
  signal?: AbortSignal,
): Promise<{ completed: boolean }> {
  const resp = await fetch('/api/chat', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: JSON.stringify({ ...body, stream: true }),
  })
  if (resp.status === 401) {
    setToken('')
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('scholar:unauthorized'))
    }
    throw new Error('登录状态已过期，请重新登录')
  }
  if (!resp.ok || !resp.body) {
    let detail = `对话请求失败 (${resp.status})`
    try {
      const errData = await resp.json()
      if (typeof errData?.detail === 'string' && errData.detail.trim()) {
        detail = errData.detail
      }
    } catch {
      /* ignore */
    }
    throw new Error(detail)
  }

  let completed = false
  const emitChunk = (chunk: string) => {
    for (const line of chunk.split('\n')) {
      if (line.startsWith('data:')) {
        const raw = line.slice(5).trim()
        if (!raw) continue
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>
          if (parsed.type === 'done' || parsed.type === 'error') {
            completed = true
          }
          onEvent(parsed)
        } catch {
          /* ignore malformed line */
        }
      }
    }
  }

  const reader = resp.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) {
      buffer += decoder.decode()
      if (buffer.trim()) {
        emitChunk(buffer.replace(/\r\n/g, '\n'))
      }
      break
    }
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
    const chunks = buffer.split('\n\n')
    buffer = chunks.pop() || ''
    for (const chunk of chunks) {
      emitChunk(chunk)
    }
  }
  return { completed }
}
