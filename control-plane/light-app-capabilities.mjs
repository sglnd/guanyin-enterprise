import Ajv from 'ajv'

const validator = new Ajv({ strict: false, validateFormats: false, addUsedSchema: false })

async function rpcMessage(response, id) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const stream = response.headers.get('content-type')?.includes('text/event-stream')
  let buffer = ''
  let bytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > 1024 * 1024) throw new Error('MCP 响应过大')
      buffer += decoder.decode(value, { stream: true })
      if (stream) {
        let split
        while ((split = /\r?\n\r?\n/.exec(buffer))) {
          const data = buffer.slice(0, split.index).split(/\r?\n/)
            .filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
          buffer = buffer.slice(split.index + split[0].length)
          if (!data) continue
          const message = JSON.parse(data)
          if (message.id === id) return message
        }
      }
    }
    if (stream) throw new Error('MCP 未返回调用结果')
    const message = JSON.parse(buffer + decoder.decode())
    if (message.id !== id) throw new Error('MCP 响应标识不匹配')
    return message
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function callLightAppMcp({ url, token, toolName, input, checkOnly = false, fetcher = fetch }) {
  let session
  let protocol = '2025-03-26'
  let sequence = 0
  const signal = AbortSignal.timeout(25_000)
  const headers = () => ({
    authorization: `Bearer ${token}`,
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
    'mcp-protocol-version': protocol,
    ...(session ? { 'mcp-session-id': session } : {}),
  })
  async function rpc(method, params, notification = false) {
    const id = ++sequence
    const response = await fetcher(url, {
      method: 'POST', redirect: 'error', signal, headers: headers(),
      body: JSON.stringify({ jsonrpc: '2.0', ...(!notification && { id }), method, params }),
    })
    if (!response.ok || notification) {
      await response.body?.cancel()
      if (!response.ok) throw new Error('MCP 服务暂不可用')
      return
    }
    session = response.headers.get('mcp-session-id') || session
    const message = await rpcMessage(response, id)
    if (message.error || !message.result) throw new Error('MCP 协议错误')
    return message.result
  }

  try {
    const hello = await rpc('initialize', {
      protocolVersion: protocol, capabilities: {}, clientInfo: { name: 'guanyin-light-app', version: '1.0' },
    })
    protocol = hello.protocolVersion || protocol
    await rpc('notifications/initialized', undefined, true)
    let tool
    let cursor
    for (let page = 0; page < 10; page++) {
      const result = await rpc('tools/list', cursor ? { cursor } : undefined)
      tool = result.tools?.find(candidate => candidate.name === toolName)
      cursor = result.nextCursor
      if (tool || !cursor) break
    }
    if (tool?.annotations?.readOnlyHint !== true || !tool.inputSchema) {
      throw Object.assign(new Error('工具未声明为只读或缺少输入约定'), { status: 403 })
    }
    const valid = validator.compile(tool.inputSchema)
    if (checkOnly) return
    if (!valid(input)) throw Object.assign(new Error('参数不符合工具输入约定'), { status: 400 })
    const result = await rpc('tools/call', { name: toolName, arguments: input })
    if (result.isError) throw new Error('MCP 工具执行失败')
    return result.structuredContent ?? result.content
  } finally {
    if (session) {
      await fetcher(url, { method: 'DELETE', redirect: 'error', headers: headers(), signal: AbortSignal.timeout(1500) })
        .then(response => response.body?.cancel()).catch(() => {})
    }
  }
}

export function lightAppSkillCatalog(response, { publicLink }) {
  if (!Array.isArray(response?.skills)) throw new Error('空间返回了无效的 Skill 清单')
  const skills = response.skills.filter(skill => typeof skill?.name === 'string' && skill.name.trim())
    .map(skill => ({
      name: skill.name,
      ...(!publicLink && typeof skill.description === 'string' ? { description: skill.description } : {}),
    }))
  return { status: 'success', scannedAt: new Date().toISOString(), total: skills.length, skills }
}
