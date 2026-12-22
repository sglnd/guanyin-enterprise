import { serveLibrary } from './light-app-libraries.mjs'
import { persistUsage } from './usage.mjs'
import { appRunTokenHash } from './light-app-store.mjs'
import { lightAppsHttp, lightAppSpaceTool, lightAppTools, lightAppDevelopmentFailure } from './light-apps.mjs'
import { callLightAppMcp, lightAppSkillCatalog } from './light-app-capabilities.mjs'
import { knowledgeHttp, knowledgeTools, knowledgeTool } from './knowledge-http.mjs'
import { knowledgeModels } from './knowledge-models.mjs'
import { strongPassword, passwordRule, requiresPasswordChange } from './public/app-password-policy.js'
import {dnsAddresses,managedEgressPolicy,managedProxyEnvironment,withManagedEgress,createEgressReconciler,assertNoExtraEgress} from './egress-policy.mjs'
import { networkRulesInput } from './network-policy.mjs'
import { discoverMcpTools } from './mcp-discovery.mjs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import * as store from './store.mjs'
import { ApiRunWorker, createDshAdapter, isTerminalApiRun, validateApiInput } from './api-runner.mjs'
import { generateApiDocumentation, normalizeApiManifest } from './api-contract.mjs'
import { removeSpaceResources, requireDeletePermissions } from './space-admin.mjs'
import { modelProviderInput, managedProviderId, modelCredentialRef, testModelConnection, modelSyncDeploymentReady, createModelSyncReconciler } from './model-registry.mjs'
import { gatewayMcpEntry, managedMcpConfigMatches } from './mcp-sync.mjs'
import { apiBuilderTools, executeApiBuilderTool, generateApiDraftWithAi } from './api-builder-mcp.mjs'
import { createIdentityToken, withoutControlPlaneCookies, withoutInboundIdentityHeaders, enterpriseSessionCookies, ENTERPRISE_SESSION_COOKIE, ENTERPRISE_INSTANCE_COOKIE } from './guanyin-identity.mjs'
import { inspectLicense, normalizeCustomerName, publicLicenseStatus } from './license.mjs'
import { runtimeVersions, versionForCreation, imageForSpace } from './runtime-versions.mjs'
import { auditPromptBeforeForward, PromptAuditError } from './prompt-audit.mjs'
import { auditSessionDelete, SessionDeleteAuditError } from './session-delete-audit.mjs'

const KNOWLEDGE_ENABLED = process.env.KNOWLEDGE_ENABLED === 'true'
const PORT = Number(process.env.PORT || 8080)
const PUBLIC_DIR = process.env.PUBLIC_DIR || '/app/public'
const NAMESPACE = process.env.DSH_NAMESPACE || 'guanyin-enterprise-instances'
const DSH_IMAGE = process.env.DSH_IMAGE || 'bankops/guanyin-enterprise-dsh:0.2.1-rc.3-gy.ent.7-arm64'
const DSH_VERSION = process.env.DSH_VERSION || '0.2.1-rc.3-gy.ent.7'
const DSH_VERSIONS = runtimeVersions({ defaultVersion: DSH_VERSION, defaultImage: DSH_IMAGE, additional: process.env.DSH_ADDITIONAL_VERSIONS })
const DSH_IMAGE_PULL_POLICY = process.env.DSH_IMAGE_PULL_POLICY || 'IfNotPresent'
const DSH_STORAGE_CLASS = process.env.DSH_STORAGE_CLASS || ''
const pvcSize = (name, fallback = '2Gi') => {
  const value = String(process.env[name] || fallback).trim()
  if (!/^[1-9]\d*(Mi|Gi|Ti)$/.test(value)) throw new Error(`${name} 必须是正整数容量，例如 2Gi、20Gi 或 1Ti`)
  return value
}
const DSH_PVC_SIZES = {
  data: pvcSize('DSH_DATA_PVC_SIZE'),
  home: pvcSize('DSH_HOME_PVC_SIZE'),
  workspace: pvcSize('DSH_WORKSPACE_PVC_SIZE'),
}
const PUBLIC_HOSTS = process.env.DSH_TRUSTED_HOSTS || 'localhost:18081,127.0.0.1:18081'
const DSH_PERMISSION_MODE = process.env.DSH_PERMISSION_MODE || 'danger-full-access'
const API_BUILDER_MCP_URL = process.env.API_BUILDER_MCP_URL || 'http://guanyin-control-plane.guanyin-enterprise-system.svc.cluster.local:18081/internal/mcp/api-builder'
const MCP_GATEWAY_URL = process.env.MCP_GATEWAY_URL || 'http://guanyin-mcp-gateway.guanyin-enterprise-system.svc.cluster.local:8080'
const EGRESS_MODE = process.env.DSH_EGRESS_MODE || 'disabled'
if (!['disabled','proxy'].includes(EGRESS_MODE)) throw new Error('DSH_EGRESS_MODE 必须为 disabled 或 proxy')
const EGRESS_VERIFIED=process.env.DSH_NETWORK_POLICY_VERIFIED==='true'
const SESSION_TTL = 12 * 60 * 60 * 1000
const IDLE_TIMEOUT_MINUTES = Number(process.env.IDLE_TIMEOUT_MINUTES || 60)
const isDevelopment = process.env.NODE_ENV !== 'production'
const LICENSE_PUBLIC_KEY = String(process.env.GUANYIN_LICENSE_PUBLIC_KEY || '').replace(/\\n/g, '\n').trim()
const activeTouches = new Map()

async function licenseStatus() {
  const saved = await store.enterpriseLicense()
  if (!saved) return { valid: false, code: 'LICENSE_REQUIRED', message: '请配置客户名称和 License', customerName: '' }
  return inspectLicense({ customerName: saved.customerName, token: saved.token, publicKey: LICENSE_PUBLIC_KEY })
}

function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`
}

function verifyPassword(password, encoded) {
  const [salt, expectedHex] = String(encoded).split(':')
  if (!salt || !expectedHex) return false
  const actual = scryptSync(password, salt, 64)
  const expected = Buffer.from(expectedHex, 'hex')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

function cookies(req) { return enterpriseSessionCookies(req.headers.cookie) }

async function currentUser(req) { return store.userBySession(cookies(req).sessionToken) }

function sendJson(res, status, value, headers = {}) {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store', ...headers })
  res.end(body)
}

function sameSecret(actual, expected) {
  const left = Buffer.from(String(actual || ''))
  const right = Buffer.from(String(expected || ''))
  return left.length === right.length && timingSafeEqual(left, right)
}

function redirect(res, location, headers = {}) {
  res.writeHead(302, { location, ...headers })
  res.end()
}

async function bodyJson(req) {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 1_000_000) throw new Error('request_too_large')
  }
  return body ? JSON.parse(body) : {}
}

function safeName(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 32)
}

function idleTimeout(value) {
  if (value === '' || value === null || value === undefined || value === 'never') return null
  const minutes = Number(value)
  return Number.isInteger(minutes) && minutes >= 15 && minutes <= 10080 ? minutes : undefined
}

function mcpInput(input, updating = false) {
  const name = String(input.name || '').trim()
  const serverName = String(input.serverName || '').trim()
  const description = String(input.description || '').trim()
  const url = String(input.url || '').trim()
  let headers
  if (!updating || input.headers !== undefined) {
    headers = typeof input.headers === 'string' ? JSON.parse(input.headers || '{}') : (input.headers || {})
    if (!headers || Array.isArray(headers) || Object.values(headers).some(value => typeof value !== 'string')) throw new Error('请求头必须是 JSON 字符串键值对象')
  }
  if (!name || !/^[A-Za-z0-9_-]{1,32}$/.test(serverName) || !/^https?:\/\/.+/.test(url)) throw new Error('MCP 名称、serverName 或服务地址无效')
  const allowedTools = Array.isArray(input.allowedTools) ? input.allowedTools : String(input.allowedTools || '').split(/[\s,，、]+/).filter(Boolean)
  if (allowedTools.some(x => typeof x !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(x))) throw new Error('工具名称请用换行、空格、逗号或顿号分隔，不支持通配符')
  const maxConcurrency = Number(input.maxConcurrency ?? 8), requestsPerMinute = Number(input.requestsPerMinute ?? 120)
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 1000 || !Number.isInteger(requestsPerMinute) || requestsPerMinute < 1 || requestsPerMinute > 100000) throw new Error('并发或频率限制无效')
  return { allowedTools: [...new Set(allowedTools)], maxConcurrency, requestsPerMinute, name, serverName, description, transport: 'streamable-http', url, headers, enabled: input.enabled === true || input.enabled === 'true' }
}

function publicUser(user) { return { id: user.id, knowledgeEnabled: KNOWLEDGE_ENABLED, mustChangePassword: requiresPasswordChange(user), username: user.username, displayName: user.displayName, role: user.role, mcpAdmin: user.mcpAdmin, apiAdmin: user.apiAdmin, knowledgeAdmin: user.knowledgeAdmin, appAdmin: user.appAdmin, tenantId: user.tenantId, tenantName: user.tenantName, enabled: user.enabled } }

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim().slice(0, 64)
}

function temporaryPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const bytes = randomBytes(16)
  return [...bytes].map(value => alphabet[value % alphabet.length]).join('')
}

function audit(entry) {
  return store.createAuditLog({ id: randomUUID(), ...entry }).catch(error => console.error('audit write failed', error))
}

function markInstanceActive(id) {
  const now = Date.now()
  if (now - (activeTouches.get(id) || 0) < 60_000) return
  activeTouches.set(id, now)
  store.touchInstance(id).catch(error => console.error('instance activity update failed', error))
}

function k8sClient() {
  const host = process.env.KUBERNETES_SERVICE_HOST
  if (!host) return null
  return {
    host,
    port: Number(process.env.KUBERNETES_SERVICE_PORT_HTTPS || 443),
    tokenPath: '/var/run/secrets/kubernetes.io/serviceaccount/token',
    caPath: '/var/run/secrets/kubernetes.io/serviceaccount/ca.crt',
  }
}

async function k8sRequest(method, path, payload) {
  const client = k8sClient()
  if (!client) throw new Error('Kubernetes API is unavailable')
  const [token, ca] = await Promise.all([readFile(client.tokenPath, 'utf8'), readFile(client.caPath)])
  const body = payload ? JSON.stringify(payload) : undefined
  return new Promise((resolve, reject) => {
    const request = https.request({ hostname: client.host, port: client.port, path, method, ca, headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      ...(body ? { 'content-type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json', 'content-length': Buffer.byteLength(body) } : {}),
    } }, response => {
      let content = ''
      response.on('data', chunk => { content += chunk })
      response.on('end', () => {
        let parsed = {}
        try { parsed = content ? JSON.parse(content) : {} }
        catch { return reject(Object.assign(new Error(`Kubernetes API returned an invalid response (${response.statusCode})`), { statusCode: response.statusCode })) }
        if (response.statusCode >= 200 && response.statusCode < 300) resolve(parsed)
        else reject(Object.assign(new Error(parsed.message || `Kubernetes API returned ${response.statusCode}`), { statusCode: response.statusCode }))
      })
    })
    request.on('error', reject)
    request.setTimeout(15_000, () => request.destroy(new Error('Kubernetes API request timed out')))
    request.end(body)
  })
}

async function createResource(kind, resource) {
  const paths = {
    ConfigMap: `/api/v1/namespaces/${NAMESPACE}/configmaps`,
    Secret: `/api/v1/namespaces/${NAMESPACE}/secrets`,
    PersistentVolumeClaim: `/api/v1/namespaces/${NAMESPACE}/persistentvolumeclaims`,
    Service: `/api/v1/namespaces/${NAMESPACE}/services`,
    Deployment: `/apis/apps/v1/namespaces/${NAMESPACE}/deployments`,
  }
  try { return await k8sRequest('POST', paths[kind], resource) }
  catch (error) {
    if (String(error.message).includes('already exists')) return undefined
    throw error
  }
}

async function upsertResource(kind, name, resource) {
  const paths = { ConfigMap: 'configmaps', Secret: 'secrets' }
  try {
    const created = await createResource(kind, resource)
    if (created) return created
    return k8sRequest('PATCH', `/api/v1/namespaces/${NAMESPACE}/${paths[kind]}/${name}`, resource)
  }
  catch (error) {
    if (!String(error.message).includes('already exists')) throw error
    return k8sRequest('PATCH', `/api/v1/namespaces/${NAMESPACE}/${paths[kind]}/${name}`, resource)
  }
}

function mcpResourceName(instance) { return `dsh-${instance.slug}-mcp` }

function delay(milliseconds) { return new Promise(resolve => setTimeout(resolve, milliseconds)) }

async function waitForDeploymentReady(path, generation, replicas, timeoutMs = 120_000) {
  if (replicas === 0) return
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const deployment = await k8sRequest('GET', path)
    const observed = Number(deployment.status?.observedGeneration || 0) >= Number(generation || 0)
    const ready = Number(deployment.status?.readyReplicas || 0) >= replicas
    const updated = Number(deployment.status?.updatedReplicas || 0) >= replicas
    const unavailable = Number(deployment.status?.unavailableReplicas || 0)
    if (observed && ready && updated && unavailable === 0) return
    await delay(2_000)
  }
  throw new Error('MCP 配置已保存，但空间刷新超时，请稍后查看空间状态')
}


async function spaceMcpToken(instance) {
  const path = `/api/v1/namespaces/${NAMESPACE}/secrets/dsh-${instance.slug}`
  const secret = await k8sRequest('GET', path)
  // Derive a separate credential, never expose the internal management token.
  const extension = Buffer.from(secret.data?.extensionToken || '', 'base64').toString('utf8')
  if (!extension) throw new Error('空间内部密钥不存在')
  const token = createHmac('sha256', extension).update('guanyin-mcp-gateway-v1').digest('hex')
  await store.setMcpGatewayToken(instance.id, token)
  if (!secret.data?.mcpProxyUrl) {
    const proxy = new URL(MCP_GATEWAY_URL); proxy.port = '8081'; proxy.username = 'space'; proxy.password = token; proxy.pathname = '/'
    await k8sRequest('PATCH', path, { stringData: { mcpProxyUrl: proxy.toString() } })
  }
  return token
}

async function callMcpManager(instance, endpoint, payload = {}) {
  const token = await instanceExtensionToken(instance)
  const response = await fetch(`http://dsh-${instance.slug}.${NAMESPACE}.svc.cluster.local:3080/__guanyin/mcp-manager/${endpoint}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-guanyin-token': token },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || `DSH MCP Manager 返回 HTTP ${response.status}`)
  if (!data.result?.ok) throw new Error(data.result?.error?.message || 'DSH MCP Manager 调用失败')
  return data.result.value
}

async function instanceExtensionToken(instance) {
  const secret = await k8sRequest('GET', `/api/v1/namespaces/${NAMESPACE}/secrets/dsh-${instance.slug}`)
  const token = Buffer.from(secret.data?.extensionToken || '', 'base64').toString('utf8')
  if (!token) throw new Error('空间内部管理密钥不存在')
  return token
}

async function removeMcpEntries(instance, id) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const current = await callMcpManager(instance, 'list')
    if (!(current.servers || []).some(item => item.id === id)) return
    if (attempt === 0) await callMcpManager(instance, 'remove', { id })
    await delay(500)
  }
  throw new Error(`MCP 配置 ${id} 删除后 DSH 重载未完成，请稍后重试`)
}

const deletingSpaces = new Set()
const mcpSyncQueues = new Map()
function applySpaceMcp(instance, refreshServerId) {
  const previous = mcpSyncQueues.get(instance.id) || Promise.resolve()
  const next = previous.catch(() => {}).then(() => reconcileSpaceMcp(instance, refreshServerId))
  mcpSyncQueues.set(instance.id, next)
  void next.finally(() => {
    if (mcpSyncQueues.get(instance.id) === next) mcpSyncQueues.delete(instance.id)
  }).catch(() => {})
  return next
}

const modelSyncQueues = new Map()
function applySpaceModels(instance) {
  const previous=modelSyncQueues.get(instance.id)||Promise.resolve()
  const next=previous.catch(()=>{}).then(async()=>{
    if(!await store.instanceById(instance.id))throw new Error('空间不存在或正在删除')
    const config=await store.spaceModelConfig(instance.id)
    if(!config.revision)return {status:'unmanaged'}
    try {
      const deployment=await k8sRequest('GET',`/apis/apps/v1/namespaces/${NAMESPACE}/deployments/dsh-${instance.slug}`)
      if(!modelSyncDeploymentReady(deployment)){await store.markModelSync(instance.id,config.revision,'pending');return {status:'pending'}}
      const providers=[]
      for(const id of config.providerIds){
        const provider=await store.modelProviderById(id)
        if(!provider?.enabled)continue
        const {authMode='api-key',...providerConfig}=provider.config
        if(authMode==='none') {
          providers.push({id:managedProviderId(provider.code),authMode:'none',config:{...providerConfig,displayName:provider.name}})
          continue
        }
        const secret=await k8sRequest('GET',`/api/v1/namespaces/${NAMESPACE}/secrets/guanyin-model-${provider.id}`)
        const apiKey=Buffer.from(secret.data?.apiKey||'','base64').toString('utf8')
        if(!apiKey)throw new Error('模型凭证未配置')
        providers.push({id:managedProviderId(provider.code),credentialRef:modelCredentialRef(provider.id),apiKey,config:{...providerConfig,displayName:provider.name}})
      }
      const defaultDefinition=config.defaultProviderId?await store.modelProviderById(config.defaultProviderId):null
      const defaultProvider=defaultDefinition?providers.find(p=>p.id===managedProviderId(defaultDefinition.code)):null
      const token=await instanceExtensionToken(instance)
      const response=await fetch(`http://dsh-${instance.slug}.${NAMESPACE}.svc.cluster.local:3080/__guanyin/models/sync`,{
        method:'POST',headers:{'content-type':'application/json','x-guanyin-token':token},
        body:JSON.stringify({providers,defaultModel:defaultProvider?{provider:defaultProvider.id,model:config.defaultModel}:null}),signal:AbortSignal.timeout(60000),
      })
      const result=await response.json().catch(()=>({}))
      if(!response.ok || result.ok!==true || !Array.isArray(result.providers)
        || JSON.stringify([...result.providers].sort())!==JSON.stringify(providers.map(p=>p.id).sort()))throw new Error('DSH 模型同步失败，请确认空间镜像支持模型管理接口并重试')
      const deploymentAfter=await k8sRequest('GET',`/apis/apps/v1/namespaces/${NAMESPACE}/deployments/dsh-${instance.slug}`)
      if(!modelSyncDeploymentReady(deploymentAfter) || deploymentAfter.metadata?.generation!==deployment.metadata?.generation){
        await store.markModelSync(instance.id,config.revision,'pending');return {status:'pending'}
      }
      const marked=await store.markModelSync(instance.id,config.revision,'synced')
      return {status:marked?'synced':'pending'}
    } catch(error){await store.markModelSync(instance.id,config.revision,'error');throw new Error('模型配置已保存，同步失败；请检查空间状态、凭证和 DSH 镜像后重试')}
  })
  modelSyncQueues.set(instance.id,next)
  void next.finally(()=>{if(modelSyncQueues.get(instance.id)===next)modelSyncQueues.delete(instance.id)}).catch(()=>{})
  return next
}
async function synchronizeProviderSpaces(id) {
  const spaces=await store.modelProviderSpaces(id),result=[]
  for(const space of spaces){try{result.push({id:space.id,...await applySpaceModels(space)})}catch{result.push({id:space.id,status:'error'})}}
  return result
}

async function waitForMcpEntry(instance, entry) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const current = await callMcpManager(instance, 'list')
    const matches = (current.servers || []).filter(item => item.id === entry.id)
    if (matches.length === 1 && managedMcpConfigMatches(matches[0], entry.config)) return
    await delay(500)
  }
  throw new Error(`MCP ${entry.config.serverName} 配置已保存，但 DSH 重载未完成，请稍后重试`)
}

async function reconcileSpaceMcp(instance, refreshServerId) {
  if (!await store.instanceById(instance.id)) throw new Error('空间不存在或正在删除')
  const name = mcpResourceName(instance)
  const labels = { 'app.kubernetes.io/name': 'dsh', 'guanyin.io/instance': instance.id, 'guanyin.io/config': 'mcp' }
  const bindings = await store.listSpaceMcpBindings(instance.id, true)
  const revision = `${Date.now()}`
  await upsertResource('ConfigMap', name, { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name, labels }, data: {
    'config.json': JSON.stringify({ revision, servers: bindings.map(({ headers, ...item }) => ({ ...item, url: `${MCP_GATEWAY_URL}/mcp/${item.id}` })) }, null, 2),
  } })
  const deploymentPath = `/apis/apps/v1/namespaces/${NAMESPACE}/deployments/dsh-${instance.slug}`
  const deployment = await k8sRequest('GET', deploymentPath)
  const replicas = Number(deployment.spec.replicas || 0)
  if (replicas === 0) return revision
  const token = await instanceExtensionToken(instance)
  const current = await callMcpManager(instance, 'list')
  const gatewayToken = await spaceMcpToken(instance)
  const desired = new Map(bindings.filter(item => item.enabled).map(item => { const entry = gatewayMcpEntry(item, gatewayToken, MCP_GATEWAY_URL); return [entry.id, entry] }))
  const apiBuilder = { id: 'guanyin-mcp-api-builder', config: {
    serverName: 'guanyin-api-builder', transport: 'streamable-http', url: API_BUILDER_MCP_URL,
    headers: { 'X-Guanyin-Instance': instance.id, 'X-Guanyin-Token': token },
  } }
  desired.set(apiBuilder.id, apiBuilder)
  if(KNOWLEDGE_ENABLED) desired.set('guanyin-mcp-knowledge',{id:'guanyin-mcp-knowledge',config:{serverName:'guanyin-knowledge',transport:'streamable-http',url:API_BUILDER_MCP_URL.replace(/api-builder$/, 'knowledge'),headers:{'X-Guanyin-Instance':instance.id,'X-Guanyin-Token':token}}})
  const managed = (current.servers || []).filter(item => item.id.startsWith('guanyin-mcp-'))
  for (const id of new Set(managed.filter(item => !desired.has(item.id)).map(item => item.id))) {
    await removeMcpEntries(instance, id)
  }
  for (const entry of desired.values()) {
    const existing = managed.filter(item => item.id === entry.id)
    const unchanged = existing.length === 1 && managedMcpConfigMatches(existing[0], entry.config)
    if (unchanged && entry.id !== `guanyin-mcp-${refreshServerId}` && entry.id !== `guanyin-mcp-${bindings.find(item => item.id === refreshServerId)?.serverName}`) continue
    if (existing.length) await removeMcpEntries(instance, entry.id)
    await callMcpManager(instance, 'add', entry)
    await waitForMcpEntry(instance, entry)
  }
  return revision
}

async function syncSpaceMcpWhenReady(instance) {
  const path = `/apis/apps/v1/namespaces/${NAMESPACE}/deployments/dsh-${instance.slug}`
  const deployment = await k8sRequest('GET', path)
  const replicas = Number(deployment.spec.replicas || 0)
  if (replicas === 0) return
  await waitForDeploymentReady(path, deployment.metadata?.generation, replicas)
  await Promise.all([applySpaceMcp(instance), applySpaceModels(instance)])
}

async function apiBuilderMcp(req, res, knowledge = false) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' }, { allow: 'POST' })
  const instanceId = String(req.headers['x-guanyin-instance'] || '')
  const instance = /^[0-9a-f-]{36}$/i.test(instanceId) ? await store.instanceById(instanceId) : undefined
  if (!instance) return sendJson(res, 401, { error: 'invalid space credential' })
  const expected = await instanceExtensionToken(instance)
  if (!sameSecret(req.headers['x-guanyin-token'], expected)) return sendJson(res, 401, { error: 'invalid space credential' })
  const message = await bodyJson(req)
  const rpc = async item => {
    const { id, method, params = {} } = item || {}
    if (method === 'initialize') return { jsonrpc: '2.0', id, result: {
      protocolVersion: '2025-03-26', capabilities: { tools: { listChanged: false } },
      serverInfo: { name: knowledge?'guanyin-knowledge':'guanyin-api-builder', version: '0.1.0' },
    } }
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
    if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: knowledge ? knowledgeTools : [...apiBuilderTools, ...lightAppTools] } }
    if (method === 'tools/call') {
      try {
        let value
        if (knowledge) value = await knowledgeTool(store.knowledge, instance.id, params.name, params.arguments || {})
        else if (lightAppTools.some(tool => tool.name === params.name)) {
          value = await lightAppSpaceTool(store.lightApps, instance, params.name, params.arguments || {}, {
            platform: store, catalog: lightAppCatalog,
            probe: (target, source) => lightAppMcp(target, source, { checkOnly: true }),
          })
        } else value = await executeApiBuilderTool(params.name, params.arguments || {}, { store, instance, audit })
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value } }
      } catch (error) {
        const message = error.code === '23505' ? '接口标识已存在，请换一个 slug' : error.message
        return { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: message }] } }
      }
    }
    if (id === undefined) return undefined
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }
  }
  const response = Array.isArray(message)
    ? (await Promise.all(message.map(rpc))).filter(Boolean)
    : await rpc(message)
  if (response === undefined || (Array.isArray(response) && response.length === 0)) {
    res.writeHead(202, { 'cache-control': 'no-store' }); return res.end()
  }
  return sendJson(res, 200, response)
}

async function manageableSpace(user, instanceId) {
  if (user.role === 'platform_admin') return store.instanceById(instanceId)
  const instance = await store.instanceOwnedByUser(instanceId, user.id)
  return instance && ['owner','operator'].includes(instance.accessRole) ? instance : undefined
}

function egressBypassHosts() {
  const ns=process.env.GUANYIN_SYSTEM_NAMESPACE||'guanyin-enterprise-system'
  const hosts=[new URL(MCP_GATEWAY_URL).hostname,new URL(API_BUILDER_MCP_URL).hostname,`guanyin-control-plane.${ns}.svc.cluster.local`]
  return [...new Set(hosts.flatMap(x=>[x,x.replace(/\.cluster\.local$/,'')]))]
}
async function migrateSpaceEgress(instance) {
  if(instance.status==='deleting')return
  if(!instance.version.startsWith('0.2.1')) { console.error(`空间 ${instance.id} 需要先升级到支持代理的 0.2.1 镜像，尚未启用隔离`);return }
  const path=`/apis/apps/v1/namespaces/${NAMESPACE}/deployments/dsh-${instance.slug}`
  let deployment
  try { deployment=await k8sRequest('GET',path) } catch(error) { if(error.statusCode===404)return;throw error }
  await spaceMcpToken(instance)
  const template=withManagedEgress(deployment,`dsh-${instance.slug}`,egressBypassHosts())
  const policies=await k8sRequest('GET',`/apis/networking.k8s.io/v1/namespaces/${NAMESPACE}/networkpolicies`)
  assertNoExtraEgress(policies.items||[],template.metadata.labels)
  const applied=JSON.stringify(template)!==JSON.stringify(deployment.spec.template)?await k8sRequest('PATCH',path,{spec:{template}}):deployment
  const replicas=Number(applied.spec.replicas||0)
  if(replicas>0)await waitForDeploymentReady(path,applied.metadata.generation,replicas)
}
async function spaceEgressState(instance) {
  if(EGRESS_MODE!=='proxy')return egressStatus
  if(!instance.version.startsWith('0.2.1'))return {ready:false,message:'此空间版本需要先升级代理能力'}
  if(!egressStatus.ready)return egressStatus
  try {
    await k8sRequest('GET',`/apis/networking.k8s.io/v1/namespaces/${NAMESPACE}/networkpolicies/guanyin-managed-space-egress`)
    const d=await k8sRequest('GET',`/apis/apps/v1/namespaces/${NAMESPACE}/deployments/dsh-${instance.slug}`)
    const n=Number(d.spec.replicas||0)
    const ready=d.spec.template.metadata.labels?.['guanyin.io/egress']==='managed'&&(!n||(Number(d.status.observedGeneration||0)>=d.metadata.generation&&Number(d.status.updatedReplicas||0)>=n&&Number(d.status.availableReplicas||0)>=n))
    return {ready,message:ready?(n?'基础连接自动放行；其他出口经过代理白名单':'基础规则已下发，下次启动时应用'):'正在迁移空间代理配置并重启'}
  } catch{return {ready:false,message:'无法确认空间和基础网络策略状态'}}
}
let egressReconciler
let egressStatus={ready:false,message:EGRESS_MODE==='proxy'?'正在应用基础网络规则':'平台未启用网络协调；已有策略可能仍生效，请联系管理员确认'}
async function ensureManagedEgress() {
  if(EGRESS_MODE!=='proxy')return
  if(!EGRESS_VERIFIED){egressStatus={ready:false,message:'CNI 策略执行能力尚未验证，平台未自动迁移空间'};return}
  if(!egressReconciler){
    const systemNamespace=process.env.GUANYIN_SYSTEM_NAMESPACE || 'guanyin-enterprise-system'
    const dnsIPs=dnsAddresses(await readFile('/etc/resolv.conf','utf8'),process.env.DSH_DNS_IPS)
    const gatewayUrl=new URL(MCP_GATEWAY_URL)
    const gatewayNamespace=process.env.MCP_GATEWAY_NAMESPACE || gatewayUrl.hostname.split('.')[1] || systemNamespace
    egressReconciler=createEgressReconciler({request:k8sRequest,policy:managedEgressPolicy({namespace:NAMESPACE,systemNamespace,gatewayNamespace,controlPort:PORT,gatewayPort:Number(gatewayUrl.port||80),dnsIPs}),list:store.listAllInstances,migrate:migrateSpaceEgress})
  }
  try {await egressReconciler.tick();egressStatus={ready:true,message:'平台基础规则已协调，额外访问通过代理白名单控制'}}catch(error){egressStatus={ready:false,message:error.message};throw error}
}
async function provision(instance) {
  await ensureManagedEgress()
  if(EGRESS_MODE==='proxy'&&!EGRESS_VERIFIED)throw new Error('管理员尚未验证网络策略执行能力，暂不能创建受管空间')
  const name = `dsh-${instance.slug}`
  const labels = { 'app.kubernetes.io/name': 'dsh', 'guanyin.io/instance': instance.id }
  // Port 3080 belongs to the lightweight Guanyin proxy and opens before the
  // DSH web process on loopback port 3081.  Marking the pod ready from 3080
  // exposes a newly-created workspace too early and produces ECONNREFUSED
  // until DSH finishes starting.  Probe the actual DSH listener instead.
  const dshReadyCommand = [
    'node', '-e',
    "const net=require('net');const s=net.connect({host:'127.0.0.1',port:3081});const t=setTimeout(()=>{s.destroy();process.exit(1)},2000);s.once('connect',()=>{clearTimeout(t);s.destroy();process.exit(0)});s.once('error',()=>{clearTimeout(t);process.exit(1)})",
  ]
  const extensionToken = randomBytes(32).toString('hex')
  const mcpToken = createHmac('sha256', extensionToken).update('guanyin-mcp-gateway-v1').digest('hex')
  const proxyUrl = new URL(MCP_GATEWAY_URL); proxyUrl.port = '8081'; proxyUrl.username = 'space'; proxyUrl.password = mcpToken
  await store.setMcpGatewayToken(instance.id, mcpToken)
  await createResource('Secret', { apiVersion: 'v1', kind: 'Secret', metadata: { name, labels }, stringData: { extensionToken, mcpProxyUrl: proxyUrl.toString() } })
  const mcpName = mcpResourceName(instance)
  await createResource('ConfigMap', { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: mcpName, labels }, data: { 'config.json': JSON.stringify({ revision: 'initial', servers: [] }) } })
  for (const suffix of ['data', 'home', 'workspace']) await createResource('PersistentVolumeClaim', {
    apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { name: `${name}-${suffix}`, labels },
    spec: { accessModes: ['ReadWriteOnce'], ...(DSH_STORAGE_CLASS ? { storageClassName: DSH_STORAGE_CLASS } : {}), resources: { requests: { storage: DSH_PVC_SIZES[suffix] } } },
  })
  await createResource('Service', { apiVersion: 'v1', kind: 'Service', metadata: { name, labels }, spec: { selector: labels, ports: [{ name: 'web', port: 3080, targetPort: 3080 }] } })
  const deploymentResource = {
    apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name, labels },
    // Each workspace uses ReadWriteOnce volumes. Recreate guarantees that an
    // update never starts two DSH processes against the same home/data PVCs.
    spec: { replicas: 1, strategy: { type: 'Recreate' }, selector: { matchLabels: labels }, template: { metadata: { labels }, spec: {
      automountServiceAccountToken: false,
      securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, fsGroupChangePolicy: 'OnRootMismatch', seccompProfile: { type: 'RuntimeDefault' } },
      // Local-path and other provisioners may mount a root-owned PVC root.
      // 0.2.1 attachment storage must chmod DSH_HOME to 0700 as its owner.
      ...(instance.version.startsWith('0.2.1') ? { initContainers: [{
        name: 'prepare-data-owner', image: imageForSpace(instance, DSH_VERSIONS), imagePullPolicy: DSH_IMAGE_PULL_POLICY,
        command: ['node', '-e', `
          const fs = require('node:fs')
          fs.chownSync('/data/dsh', 1000, 1000)
          fs.chmodSync('/data/dsh', 0o700)
          // Volume setup can restore group access to an existing credential file.
          let fd
          try {
            fd = fs.openSync('/data/dsh/.credentials.yaml',
              fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
          } catch (error) {
            if (error.code !== 'ENOENT') throw error
          }
          if (fd !== undefined) {
            try {
              const stat = fs.fstatSync(fd)
              if (!stat.isFile() || stat.nlink !== 1) throw new Error('Expected a regular credential file without hard links')
              fs.fchmodSync(fd, 0o600)
              fs.fchownSync(fd, 1000, 1000)
            } finally {
              fs.closeSync(fd)
            }
          }
        `],
        // The init process must open the credential even on an existing 0700 volume.
        securityContext: { runAsNonRoot: false, runAsUser: 0, runAsGroup: 0, allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'], add: ['CHOWN', 'FOWNER', 'DAC_OVERRIDE'] } },
        volumeMounts: [{ name: 'data', mountPath: '/data/dsh' }],
      }] } : {}),
      containers: [{ name: 'dsh', image: imageForSpace(instance, DSH_VERSIONS), imagePullPolicy: DSH_IMAGE_PULL_POLICY, ports: [{ containerPort: 3080 }],
        env: [
          ...(EGRESS_MODE==='proxy'&&instance.version.startsWith('0.2.1')?managedProxyEnvironment(name,egressBypassHosts()):[]),
          { name: 'GUANYIN_USAGE_URL', value: `http://guanyin-control-plane.guanyin-enterprise-system.svc.cluster.local:18080/internal/usage/${instance.id}` },
          { name: 'GUANYIN_BROWSER_PROXY_URL', valueFrom: { secretKeyRef: { name, key: 'mcpProxyUrl', optional: true } } },
          { name: 'HTTPS_PROXY', valueFrom: { secretKeyRef: { name, key: 'mcpProxyUrl', optional: true } } },
          { name: 'HTTP_PROXY', valueFrom: { secretKeyRef: { name, key: 'mcpProxyUrl', optional: true } } },
          { name: 'NO_PROXY', value: '.svc,.svc.cluster.local,localhost,127.0.0.1' },
          ...(instance.version.startsWith('0.2.1') && process.env.GUANYIN_WORKFLOW_ENABLED === '1' ? [{ name: 'GUANYIN_WORKFLOW_ENABLED', value: '1' }] : []),
          { name: 'DSH_HOME', value: '/data/dsh' }, { name: 'BANKOPS_WEB_PROXY', value: '1' },
          { name: 'DSH_BROWSER_AUTH_MODE', value: 'trusted-host' }, { name: 'DSH_TRUSTED_HOSTS', value: PUBLIC_HOSTS },
          { name: 'DSH_PERMISSION_MODE', value: DSH_PERMISSION_MODE },
          { name: 'DSH_EXT_TOKEN', valueFrom: { secretKeyRef: { name, key: 'extensionToken' } } },
        ],
        securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } },
        resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { cpu: '2', memory: '4Gi' } },
        // A startup probe gives first-run profile migration enough time without
        // confusing initialization with a permanently unhealthy pod.
        startupProbe: { tcpSocket: { port: 3080 }, periodSeconds: 10, timeoutSeconds: 10, failureThreshold: 60 },
        readinessProbe: { exec: { command: dshReadyCommand }, periodSeconds: 5, timeoutSeconds: 3, failureThreshold: 12 },
        volumeMounts: [{ name: 'data', mountPath: '/data/dsh' }, { name: 'home', mountPath: '/home/node' }, { name: 'workspace', mountPath: '/workspace' },
          { name: 'guanyin-mcp-config', mountPath: '/etc/guanyin/mcp', readOnly: true }],
      }],
      volumes: [{ name: 'data', persistentVolumeClaim: { claimName: `${name}-data` } }, { name: 'home', persistentVolumeClaim: { claimName: `${name}-home` } }, { name: 'workspace', persistentVolumeClaim: { claimName: `${name}-workspace` } },
        { name: 'guanyin-mcp-config', configMap: { name: mcpName } }],
    } } },
  }
  if(EGRESS_MODE==='proxy'&&instance.version.startsWith('0.2.1'))deploymentResource.spec.template=withManagedEgress(deploymentResource,name,egressBypassHosts())
  await createResource('Deployment',deploymentResource)
}

async function refreshInstanceStatus(instance, { currentRevision = false } = {}) {
  if (instance.status === 'deleting') return
  try {
    const deployment = await k8sRequest('GET', `/apis/apps/v1/namespaces/${NAMESPACE}/deployments/dsh-${instance.slug}`)
    const ready = currentRevision ? modelSyncDeploymentReady(deployment) : deployment.status?.readyReplicas > 0
    instance.status = deployment.spec?.replicas === 0 ? 'stopped' : ready ? 'running' : 'starting'
  } catch { instance.status = 'error' }
  await store.updateInstance(instance.id, { status: instance.status })
}

async function scaleInstance(instance, replicas) {
  // A resumed space must get a fresh idle window before it becomes running.
  // Otherwise its pre-sleep last_active_at can immediately put it back to sleep.
  if (replicas > 0) await store.touchInstance(instance.id)
  await k8sRequest('PATCH', `/apis/apps/v1/namespaces/${NAMESPACE}/deployments/dsh-${instance.slug}/scale`, { spec: { replicas } })
  const status = replicas === 0 ? 'stopped' : 'starting'
  await store.updateInstance(instance.id, { status, error: null })
  instance.status = status
  if (replicas > 0) {
    const path = `/apis/apps/v1/namespaces/${NAMESPACE}/deployments/dsh-${instance.slug}`
    void (async () => {
      try {
        const deployment = await k8sRequest('GET', path)
        await waitForDeploymentReady(path, deployment.metadata?.generation, replicas)
        await Promise.all([applySpaceMcp(instance), applySpaceModels(instance)])
      } catch (error) {
        console.error(`failed to synchronize MCP for ${instance.id} after start:`, error)
      }
    })()
  }
  return instance
}

function apiSecret(req) {
  const authorization = String(req.headers.authorization || '')
  if (/^Bearer\s+\S+$/i.test(authorization)) return authorization.replace(/^Bearer\s+/i, '')
  return String(req.headers['x-api-key'] || '')
}

function publicRun(run) {
  return {
    id: run.id, requestId: run.requestId, conversationKey: run.conversationKey, status: run.status,
    output: run.output, error: run.errorCode ? { code: run.errorCode, message: run.errorMessage } : null,
    queuedAt: run.queuedAt, startedAt: run.startedAt, completedAt: run.completedAt,
  }
}

async function adapterForRun(run) {
  const instance = { id: run.instanceId, slug: run.instanceSlug }
  return createDshAdapter({ instance, token: await instanceExtensionToken(instance), namespace: NAMESPACE })
}

async function ensureApiInstanceReady(run) {
  const instance = await store.instanceById(run.instanceId)
  if (!instance) throw Object.assign(new Error('接口所属空间不存在'), { code: 'SPACE_NOT_FOUND' })
  await refreshInstanceStatus(instance)
  if (instance.status === 'stopped' || instance.status === 'stopping') await scaleInstance(instance, 1)
  if (instance.status !== 'running') {
    const path = `/apis/apps/v1/namespaces/${NAMESPACE}/deployments/dsh-${instance.slug}`
    const deployment = await k8sRequest('GET', path)
    await waitForDeploymentReady(path, deployment.metadata?.generation, 1)
  }
  markInstanceActive(instance.id)
}

async function streamRunEvents(req, res, run) {
  let closed = false
  res.on('close', () => { closed = true })
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive', 'x-accel-buffering': 'no',
  })
  res.write(': connected\n\n')
  let cursor = Math.max(Number(req.headers['last-event-id'] || 0) || 0, 0)
  let heartbeatAt = Date.now()
  while (!closed) {
    // Read status first. A terminal state guarantees the event has been committed.
    const current = await store.apiRunById(run.id, run.credentialId)
    if (!current || closed) break
    const events = await store.listApiRunEvents(run.id, cursor)
    if (closed) break
    for (const event of events) {
      cursor = Number(event.sequence)
      res.write(`id: ${cursor}\nevent: ${event.eventType}\ndata: ${JSON.stringify(event.data)}\n\n`)
    }
    if (isTerminalApiRun(current.status) && events.length === 0) break
    if (Date.now() - heartbeatAt >= 15_000) { res.write(': heartbeat\n\n'); heartbeatAt = Date.now() }
    await delay(750)
  }
  if (!res.writableEnded) res.end()
}

async function openApi(req, res, path) {
  const secret = apiSecret(req)
  if (!secret) return sendJson(res, 401, { error: { code: 'UNAUTHORIZED', message: '缺少 API Key' } })
  const create = path.match(/^\/openapi\/v1\/runs\/([a-z0-9-]+)$/)
  if (create && req.method === 'POST') {
    const invocation = await store.resolveApiInvocation(create[1], secret)
    if (!invocation) return sendJson(res, 403, { error: { code: 'FORBIDDEN', message: 'API Key 无权调用该接口' } })
    const body = await bodyJson(req)
    const input = body.input === undefined ? body : body.input
    const validation = validateApiInput(invocation.contract, input)
    if (!validation.valid) return sendJson(res, 400, { error: { code: 'INPUT_SCHEMA_VALIDATION_FAILED', message: '输入不符合接口 Schema', details: validation.errors } })
    const maxQueueSize = Math.max(Number(invocation.contract?.maxQueueSize || 100), 1)
    const requestId = String(req.headers['x-request-id'] || randomUUID()).slice(0, 128)
    const conversationKey = body.conversationKey == null ? null : String(body.conversationKey).slice(0, 128)
    const result = await store.createApiRun({ id: randomUUID(), apiReleaseId: invocation.apiReleaseId, credentialId: invocation.credentialId,
      instanceId: invocation.instanceId, requestId, conversationKey, input, maxQueueSize })
    if (result.unavailable) return sendJson(res, 409, { error: { code: 'SPACE_UNAVAILABLE', message: '空间不存在或正在删除' } })
    if (result.capacityFull) return sendJson(res, 429, { error: { code: 'TASK_CAPACITY_FULL', message: '后台任务已达 20 个，请稍后重试' } }, { 'retry-after': '5' })
    if (result.queueFull) return sendJson(res, 429, { error: { code: 'QUEUE_FULL', message: '接口队列已满，请稍后重试' } }, { 'retry-after': '5' })
    if (!result.run) return sendJson(res, 409, { error: { code: 'REQUEST_ID_CONFLICT', message: 'requestId 已被其他凭证使用' } })
    return sendJson(res, result.created ? 202 : 200, { run: publicRun(result.run), events: `/openapi/v1/runs/${result.run.id}/events` })
  }
  const credential = await store.apiCredentialBySecret(secret)
  if (!credential) return sendJson(res, 401, { error: { code: 'UNAUTHORIZED', message: 'API Key 无效或已过期' } })
  const events = path.match(/^\/openapi\/v1\/runs\/([0-9a-f-]{36})\/events$/i)
  if (events && req.method === 'GET') {
    const run = await store.apiRunById(events[1], credential.id)
    if (!run) return sendJson(res, 404, { error: { code: 'RUN_NOT_FOUND', message: '运行记录不存在' } })
    return streamRunEvents(req, res, run)
  }
  const target = path.match(/^\/openapi\/v1\/runs\/([0-9a-f-]{36})$/i)
  if (target && req.method === 'GET') {
    const run = await store.apiRunById(target[1], credential.id)
    return run ? sendJson(res, 200, { run: publicRun(run) }) : sendJson(res, 404, { error: { code: 'RUN_NOT_FOUND', message: '运行记录不存在' } })
  }
  if (target && req.method === 'DELETE') {
    const current = await store.apiRunById(target[1], credential.id)
    if (!current) return sendJson(res, 404, { error: { code: 'RUN_NOT_FOUND', message: '运行记录不存在' } })
    if (isTerminalApiRun(current.status)) return sendJson(res, 200, { run: publicRun(current) })
    const cancelled = await store.cancelApiRun(current.id, credential.id)
    if (!cancelled) return sendJson(res, 200, { run: publicRun(await store.apiRunById(current.id, credential.id)) })
    if (cancelled.dshSessionId) {
      const context = await store.apiRunExecutionContext(cancelled.id)
      const adapter = await adapterForRun(context)
      await adapter.cancel(cancelled.dshSessionId).catch(() => {})
    }
    return sendJson(res, 200, { run: publicRun(cancelled) })
  }
  return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: '接口不存在' } })
}

async function modelWithCredential(id) {
  const provider = await store.modelProviderById(id)
  if (!provider?.enabled) return null
  if (provider.config.authMode === 'none') return provider
  const secret = await k8sRequest('GET', `/api/v1/namespaces/${NAMESPACE}/secrets/guanyin-model-${provider.id}`)
  return { ...provider, apiKey: Buffer.from(secret.data?.apiKey || '', 'base64').toString('utf8') }
}

const lightModels = knowledgeModels(modelWithCredential)
const developmentRequests = new Set()

async function startLightAppDevelopment({ req, user, app, requirement }) {
  const instance = await selectedInstance(req)
  if (!instance || instance.id !== app.instance_id) {
    throw Object.assign(new Error('请先进入应用所属空间'), { status: 403 })
  }
  if (!/^0\.2\.1($|[-.])/.test(instance.version || '')) {
    throw Object.assign(new Error('应用开发需要启用应用会话能力的 DSH 0.2.1 空间'), { status: 409 })
  }
  const previous = await store.lightApps.development(app.id, user.id)
  if (!previous && !requirement) return null
  if (developmentRequests.size >= 3) {
    throw Object.assign(new Error('开发会话正在准备，请稍后再试'), { status: 429 })
  }
  const key = `${app.id}:${user.id}`
  if (developmentRequests.has(key)) throw Object.assign(new Error('开发会话正在准备，请稍后再试'), { status: 409 })
  developmentRequests.add(key)
  let stage = 'workspace'
  try {
    await refreshInstanceStatus(instance, { currentRevision: true })
    if (instance.status === 'stopped' || instance.status === 'stopping') {
      await scaleInstance(instance, 1)
      return { starting: true }
    }
    if (instance.status === 'starting' || instance.status === 'provisioning') return { starting: true }
    if (instance.status !== 'running') {
      throw Object.assign(new Error('无法确认空间运行状态，请在空间管理中查看部署状态'), { status: 502 })
    }
    markInstanceActive(instance.id)
    stage = 'session'
    const adapter = await adapterForRun({ instanceId: instance.id, instanceSlug: instance.slug })
    const sessionId = await store.lightApps.develop(app.id, user.id, requirement, async (draft, markCreated) => {
      const { sessionId, requestId } = draft
      if (!draft.created) {
        const created = await adapter.createDevelopmentSession(sessionId)
        if (created?.sessionId !== sessionId) throw new Error('空间没有接受指定会话标识')
        await markCreated()
      }
      await adapter.renameSession(sessionId, `应用开发 · ${app.name}`)
      const text = [
        `应用名称：${app.name}`,
        `应用 ID：${app.id}`,
        '开发需求：',
        draft.requirement,
        '',
        '遵守 light_app_get_draft 返回的模块开发规范 guide。原有应用默认保留界面、交互和依赖，不要主动重构。新增图表、拓扑等需求可按需查阅 light_app_get_reference、light_app_get_example 和 light_app_get_template，按名称声明 libraries，不使用公网资源。',
        '已发布接口的耗时操作优先使用 guanyin.start(操作名, 参数) 提交任务，再用 guanyin.status(runId) 查询状态，展示排队、运行和最终结果。页面重新打开时，用 guanyin.latest(操作名) 找回最近任务后继续查询。提交被拒绝时显示提示，由用户决定是否重试。',
        '请先调用 light_app_get_draft 获取最新草稿、revision 和 workspacePath。在该项目目录维护 index.html、style.css 和 app.js，保留仍适用的已有功能。从 capabilities 选择所属空间的能力，用 guanyin.call(操作名, 参数) 调用。完成后调用 light_app_save_draft 同步 files、revision 和完整 operations 映射。没有改变能力时可以省略 operations。',
      ].join('\n')
      await store.createAuditLog({
        id: requestId, idempotent: true, actorUserId: user.id, targetUserId: user.id,
        targetInstanceId: instance.id, action: 'user_chat_input',
        details: {
          sessionId, requestId, texts: [text], runtimeVersion: instance.version,
          spaceName: instance.name, userName: user.displayName || user.username,
          tenantId: instance.tenantId, impersonated: instance.impersonated, ip: clientIp(req),
        },
      })
      stage = 'prompt'
      const response = await adapter.prompt({ sessionId, requestId, content: [{ type: 'text', text }], actor: { userId: user.id, source: 'web' } })
      if (!response?.accepted) throw new Error('空间没有接受开发需求')
    }, async sessionId => {
      try {
        await adapter.listSkills(sessionId)
        return true
      } catch (error) {
        if (error.code === 'session/not-found' || error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return false
        throw error
      }
    })
    return sessionId ? { sessionId } : null
  } catch (error) {
    if (error.status) throw error
    const code = error.code || error.cause?.code || error.name
    const failure = lightAppDevelopmentFailure(error, stage)
    if (failure.starting) return failure
    console.error('light app development session unavailable', { space: instance.id, stage, code, method: error.dshMethod, httpStatus: error.httpStatus })
    throw Object.assign(new Error(failure.message), { status: failure.status })
  } finally { developmentRequests.delete(key) }
}

async function lightAppCatalog(instanceId) {
  const [space, bindings, config, providers, apiReleases] = await Promise.all([
    store.instanceById(instanceId), store.listSpaceMcpBindings(instanceId),
    store.spaceModelConfig(instanceId), store.listModelProviders(), store.appApiReleases(instanceId),
  ])
  return space ? [{
    id: space.id, name: space.name, apiReleases, skillsCatalog: space.version.startsWith('0.2.1'),
    mcp: bindings.filter(binding => binding.enabled && binding.allowedTools?.length)
      .map(({ id, name, allowedTools }) => ({ id, name, tools: allowedTools })),
    models: providers.filter(p => p.enabled && p.config.api === 'openai-completions' && config.providerIds.includes(p.id))
      .map(p => ({ id: p.id, name: p.name, models: p.config.models.map(({ id, name }) => ({ id, name })) })),
  }] : []
}

async function lightAppMcp(target, source, options) {
  const token = await spaceMcpToken(source)
  return callLightAppMcp({
    url: new URL(`/mcp/${target.serverId}`, MCP_GATEWAY_URL), token, toolName: target.tool, ...options,
  })
}

async function invokePublishedAppApi(target, source, input, context) {
  const fail = (status, message) => { throw Object.assign(new Error(message), { status }) }
  const release = await store.appApiInvocation(source.id, target.releaseId)
  if (!release) fail(403, '所属空间的接口版本已下线或不可用')
  if (context.publicLink && release.contract?.executor !== 'workspace-skills') fail(403, '免登录应用只允许调用平台的只读接口')
  if (!validateApiInput(release.contract, input).valid) fail(400, '输入不符合发布接口的 Schema')
  const credentialId = await store.appApiCredential({
    appId: context.appId, appName: context.appName, instanceId: source.id, releaseId: release.id, ownerId: release.ownerId,
  })
  if (!credentialId) fail(403, '应用的接口调用凭据已撤销')
  const token = randomBytes(32).toString('base64url')
  const result = await store.createApiRun({
    id: randomUUID(), apiReleaseId: release.id, credentialId, instanceId: source.id,
    requestId: randomUUID(), input, appCall: { id: context.callId, lookupHash: appRunTokenHash(token) },
    conversationKey: release.contract.executor === 'workspace-skills' ? 'workspace-skill-catalog' : null,
    maxQueueSize: Math.max(Number(release.contract.maxQueueSize || 100), 1),
  })
  if (result.capacityFull) fail(429, '后台任务已达 20 个，请稍后重试')
  if (result.queueFull) fail(429, '接口队列已满，请稍后重试')
  if (!result.run) fail(409, '接口暂不可用')
  return { runId: result.run.id, status: result.run.status, token }
}

const handleLightApp = lightAppsHttp({
  apps: store.lightApps, platform: store, sendJson, bodyJson, startDevelopment: startLightAppDevelopment,
  targets: async (instanceId, tenantId) => {
    const [capabilities, users] = await Promise.all([lightAppCatalog(instanceId), store.lightAppUsers(tenantId)])
    return { capabilities, users }
  },
  invoke: async (target, source, input, context) => {
    if (target.kind === 'mcp') return lightAppMcp(target, source, { input })
    if (target.kind === 'api') return invokePublishedAppApi(target, source, input, context)
    if (target.kind !== 'skills') return lightModels.lightApp(target, input, event =>
      persistUsage(() => store.recordLightAppUsage(source, context.callId, event), context.callId))
    const sessionId = await store.lightApps.skillCatalogSession(context.appId)
    if (!sessionId) throw Object.assign(new Error('请先创建这个应用的空间开发会话'), { status: 400 })
    const adapter = await adapterForRun({ instanceId: source.id, instanceSlug: source.slug })
    return lightAppSkillCatalog(await adapter.listSkills(sessionId), context)
  },
})

async function api(req, res, path) {
  if (path === '/api/license/status' && req.method === 'GET') return sendJson(res, 200, { license: publicLicenseStatus(await licenseStatus()) })
  if (path === '/api/license/activate' && req.method === 'POST') {
    const input = await bodyJson(req)
    const customerName = normalizeCustomerName(input.customerName)
    const token = String(input.token || '').trim()
    const result = inspectLicense({ customerName, token, publicKey: LICENSE_PUBLIC_KEY })
    if (!result.valid) return sendJson(res, 400, { error: result.message, code: result.code })
    await store.saveEnterpriseLicense(customerName, token)
    return sendJson(res, 200, { license: publicLicenseStatus(result) })
  }
  if (path === '/api/login' && req.method === 'POST') {
    const license = await licenseStatus()
    if (!license.valid) return sendJson(res, 403, { error: license.message, code: license.code })
    const input = await bodyJson(req)
    const user = await store.userByUsername(String(input.username || '').trim())
    if (!user || !user.enabled || !verifyPassword(String(input.password || ''), user.passwordHash)) return sendJson(res, 401, { error: '用户名或密码错误' })
    const token = randomBytes(32).toString('base64url')
    if (!await store.createSession(token, user.id, Date.now() + SESSION_TTL, user.passwordHash)) return sendJson(res, 401, { error: '账号或密码已变更，请重新登录' })
    await audit({ actorUserId: user.id, action: 'user_login', targetUserId: user.id, details: { ip: clientIp(req) } })
    return sendJson(res, 200, { user: publicUser(user) }, { 'set-cookie': `${ENTERPRISE_SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL / 1000}` })
  }
  const user = await currentUser(req)
  if (path === '/api/light-apps' || path.startsWith('/api/light-apps/')) {
    if (user && requiresPasswordChange(user)) {
      const visitorRoute = /^\/api\/light-apps\/[0-9a-f-]{36}\/(?:content|invoke|run-status)$/i.test(path)
      if (visitorRoute) return handleLightApp(req, res, path, undefined)
      return sendJson(res, 403, { error: '请先修改密码' })
    }
    return handleLightApp(req, res, path, user)
  }
  if (!user) return sendJson(res, 401, { error: '请先登录' })
  if (path === '/api/logout' && req.method === 'POST') {
    await audit({ actorUserId: user.id, action: 'user_logout', targetUserId: user.id, details: { ip: clientIp(req) } })
    await store.deleteSession(cookies(req).sessionToken)
    return sendJson(res, 200, { ok: true }, { 'set-cookie': `${ENTERPRISE_SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0` })
  }
  if(path.startsWith('/api/knowledge')){if(!KNOWLEDGE_ENABLED)return sendJson(res,404,{error:'知识库验证版未启用'});if(requiresPasswordChange(user))return sendJson(res,403,{error:'请先修改密码'});return knowledgeHttp(req,res,path,{k:store.knowledge,user,bodyJson,sendJson,sync:async id=>{const instance=await store.instanceById(id);if(!instance||instance.status==='stopped')return false;await syncSpaceMcpWhenReady(instance);return true}})}
  if (path === '/api/me') return sendJson(res, 200, { user: publicUser(user), version: DSH_VERSION })
  if (path === '/api/change-password' && req.method === 'POST') {
    const input = await bodyJson(req)
    if (!verifyPassword(String(input.currentPassword || ''), user.passwordHash)) return sendJson(res, 400, { error: '当前密码不正确' })
    if (!strongPassword(input.newPassword)) return sendJson(res, 400, { error: passwordRule })
    if (input.newPassword !== input.confirmPassword) return sendJson(res, 400, { error: '两次输入的新密码不一致' })
    if (verifyPassword(input.newPassword, user.passwordHash)) return sendJson(res, 400, { error: '新密码不能与当前密码相同' })
    if (!await store.completePasswordChange(user.id, user.passwordHash, hashPassword(input.newPassword))) return sendJson(res, 409, { error: '账号或密码已变更，请重新登录' })
    await audit({ actorUserId: user.id, action: 'user_password_change', targetUserId: user.id, details: { sessionsRevoked: true, ip: clientIp(req) } })
    return sendJson(res, 200, { ok: true }, { 'set-cookie': [`${ENTERPRISE_SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,`${ENTERPRISE_INSTANCE_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`] })
  }
  if (requiresPasswordChange(user)) return sendJson(res, 403, { error: '请先修改登录密码', code: 'PASSWORD_CHANGE_REQUIRED' })
  const canManageApi = user.role === 'platform_admin' || user.apiAdmin
  if (path === '/api/api-builder/generate' && req.method === 'POST') {
    if (!canManageApi) return sendJson(res, 403, { error: '需要平台管理员或接口管理员权限' })
    const input = await bodyJson(req)
    const instance = await store.instanceById(input.instanceId)
    const requirement = String(input.requirement || '').trim()
    if (!instance || requirement.length < 10 || requirement.length > 4_000) return sendJson(res, 400, { error: '请选择空间，并填写 10–4000 字的接口需求' })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('AI generation timeout')), 120_000)
    try {
      await ensureApiInstanceReady({ instanceId: instance.id })
      const adapter = createDshAdapter({ instance, token: await instanceExtensionToken(instance), namespace: NAMESPACE })
      const suggestion = await generateApiDraftWithAi(adapter, requirement, {
        signal: controller.signal,
        registerUsage: (sessionId, requestId) => store.registerBuilderUsage(instance, user, sessionId, requestId),
      })
      await audit({ actorUserId: user.id, action: 'api_definition_ai_generate', targetInstanceId: instance.id,
        details: { source: 'console-ai-helper', ip: clientIp(req) } })
      return sendJson(res, 200, { suggestion })
    } catch (error) {
      const message = controller.signal.aborted ? 'AI 生成超时，请稍后重试' : error.message
      return sendJson(res, 502, { error: message })
    } finally { clearTimeout(timer) }
  }
  if (path === '/api/api-catalog' && req.method === 'GET') {
    if (!canManageApi) return sendJson(res, 403, { error: '需要平台管理员或接口管理员权限' })
    const [instances, identity] = await Promise.all([store.listAllInstances(), store.overview()])
    const members = Object.fromEntries(await Promise.all(instances.map(async instance => [instance.id, await store.listInstanceMembers(instance.id)])))
    return sendJson(res, 200, { instances, users: identity.users.map(publicUser), members })
  }
  if (path === '/api/api-definitions' && req.method === 'GET') {
    return sendJson(res, 200, { definitions: await store.listApiDefinitions(user, canManageApi), canManage: canManageApi })
  }
  if (path === '/api/api-definitions' && req.method === 'POST') {
    if (!canManageApi) return sendJson(res, 403, { error: '需要平台管理员或接口管理员权限' })
    try {
      const input = await bodyJson(req); const slug = safeName(input.slug); const name = String(input.name || '').trim()
      const instance = await store.instanceById(input.instanceId); const owner = await store.userById(input.ownerUserId)
      const members = instance ? await store.listInstanceMembers(instance.id) : []
      if (!slug || !name || !instance || !owner || !members.some(member => member.id === owner.id)) throw new Error('接口名称、标识、空间或负责人无效')
      const definition = await store.createApiDefinition({ id: randomUUID(), slug, name, description: String(input.description || '').trim(),
        instanceId: instance.id, ownerUserId: owner.id, manifest: normalizeApiManifest(input), createdBy: user.id })
      await audit({ actorUserId: user.id, action: 'api_definition_create', targetInstanceId: instance.id, details: { apiDefinitionId: definition.id, slug, ip: clientIp(req) } })
      return sendJson(res, 201, { definition })
    } catch (error) { return sendJson(res, error.code === '23505' ? 409 : 400, { error: error.code === '23505' ? '接口标识已存在' : error.message }) }
  }
  const apiDefinition = path.match(/^\/api\/api-definitions\/([^/]+)$/)
  if (apiDefinition && req.method === 'PATCH') {
    if (!canManageApi) return sendJson(res, 403, { error: '需要平台管理员或接口管理员权限' })
    const current = await store.apiDefinitionById(apiDefinition[1]); if (!current) return sendJson(res, 404, { error: '接口不存在' })
    if (current.status === 'retired') return sendJson(res, 409, { error: '已下线接口不可编辑' })
    try {
      const input = await bodyJson(req); const instance = await store.instanceById(input.instanceId); const owner = await store.userById(input.ownerUserId)
      const members = instance ? await store.listInstanceMembers(instance.id) : []
      if (!safeName(input.slug) || !String(input.name || '').trim() || !owner || !members.some(member => member.id === owner.id)) throw new Error('接口名称、标识、空间或负责人无效')
      const definition = await store.updateApiDefinition(current.id, { slug: safeName(input.slug), name: String(input.name).trim(), description: String(input.description || '').trim(),
        instanceId: instance.id, ownerUserId: owner.id, manifest: normalizeApiManifest(input) })
      await audit({ actorUserId: user.id, action: 'api_definition_update', targetInstanceId: instance.id, details: { apiDefinitionId: current.id, ip: clientIp(req) } })
      return sendJson(res, 200, { definition })
    } catch (error) { return sendJson(res, error.code === '23505' ? 409 : 400, { error: error.code === '23505' ? '接口标识已存在' : error.message }) }
  }
  const validateDefinition = path.match(/^\/api\/api-definitions\/([^/]+)\/validate$/)
  if (validateDefinition && req.method === 'POST') {
    if (!canManageApi) return sendJson(res, 403, { error: '需要平台管理员或接口管理员权限' })
    const definition = await store.apiDefinitionById(validateDefinition[1]); if (!definition) return sendJson(res, 404, { error: '接口不存在' })
    if (definition.status === 'retired') return sendJson(res, 409, { error: '已下线接口不可重新校验' })
    try { normalizeApiManifest(definition.draftManifest) } catch (error) { return sendJson(res, 400, { error: error.message }) }
    await store.setApiDefinitionValidated(definition.id)
    await audit({ actorUserId: user.id, action: 'api_definition_validate', targetInstanceId: definition.instanceId, details: { apiDefinitionId: definition.id, ip: clientIp(req) } })
    return sendJson(res, 200, { validated: true })
  }
  const publishDefinition = path.match(/^\/api\/api-definitions\/([^/]+)\/publish$/)
  if (publishDefinition && req.method === 'POST') {
    if (!canManageApi) return sendJson(res, 403, { error: '需要平台管理员或接口管理员权限' })
    const definition = await store.apiDefinitionById(publishDefinition[1]); if (!definition) return sendJson(res, 404, { error: '接口不存在' })
    if (definition.status === 'retired') return sendJson(res, 409, { error: '已下线接口不可重新发布' })
    const release = await store.publishApiDefinition(definition.id, row => generateApiDocumentation({ slug: row.slug, name: row.name,
      description: row.description, version: row.version, contract: row.contract }), user.id)
    if (!release) return sendJson(res, 409, { error: '请先校验接口草稿，再进行发布' })
    await audit({ actorUserId: user.id, action: 'api_definition_publish', targetInstanceId: definition.instanceId, details: { apiDefinitionId: definition.id, releaseId: release.id, version: release.version, ip: clientIp(req) } })
    return sendJson(res, 201, { release })
  }
  const retireDefinition = path.match(/^\/api\/api-definitions\/([^/]+)\/retire$/)
  if (retireDefinition && req.method === 'POST') {
    if (!canManageApi) return sendJson(res, 403, { error: '需要平台管理员或接口管理员权限' })
    const definition = await store.apiDefinitionById(retireDefinition[1]); if (!definition) return sendJson(res, 404, { error: '接口不存在' })
    await store.retireApiDefinition(definition.id)
    await audit({ actorUserId: user.id, action: 'api_definition_retire', targetInstanceId: definition.instanceId, details: { apiDefinitionId: definition.id, ip: clientIp(req) } })
    return sendJson(res, 200, { retired: true })
  }
  const definitionDocs = path.match(/^\/api\/api-definitions\/([^/]+)\/documentation$/)
  if (definitionDocs && req.method === 'GET') {
    const definition = await store.apiDefinitionById(definitionDocs[1]); if (!definition) return sendJson(res, 404, { error: '接口不存在' })
    if (!canManageApi && !await manageableSpace(user, definition.instanceId)) return sendJson(res, 403, { error: '无权查看接口文档' })
    const release = await store.apiReleaseByDefinition(definition.id)
    return release ? sendJson(res, 200, { release }) : sendJson(res, 404, { error: '接口尚未发布' })
  }
  const definitionRuns = path.match(/^\/api\/api-definitions\/([^/]+)\/runs$/)
  if (definitionRuns && req.method === 'GET') {
    const definition = await store.apiDefinitionById(definitionRuns[1]); if (!definition) return sendJson(res, 404, { error: '接口不存在' })
    if (!canManageApi && !await manageableSpace(user, definition.instanceId)) return sendJson(res, 403, { error: '无权查看接口运行记录' })
    const runs = await store.listApiRunsByDefinition(definition.id)
    return sendJson(res, 200, { runs: runs.map(run => ({ ...publicRun(run), credentialName: run.credentialName, keyPrefix: run.keyPrefix })) })
  }
  const managedRunEvents = path.match(/^\/api\/api-runs\/([0-9a-f-]{36})\/events$/i)
  if (managedRunEvents && req.method === 'GET') {
    const run = await store.apiRunById(managedRunEvents[1]); if (!run) return sendJson(res, 404, { error: '运行记录不存在' })
    if (!canManageApi && !await manageableSpace(user, run.instanceId)) return sendJson(res, 403, { error: '无权查看运行事件' })
    return sendJson(res, 200, { events: await store.listApiRunEvents(run.id, 0, 500) })
  }
  const spaceCredentials = path.match(/^\/api\/instances\/([^/]+)\/api-credentials$/)
  if (spaceCredentials && req.method === 'GET') {
    const instance = await manageableSpace(user, spaceCredentials[1]); if (!instance) return sendJson(res, 403, { error: '无权管理该空间的接口凭证' })
    return sendJson(res, 200, { credentials: await store.listApiCredentials(instance.id) })
  }
  if (spaceCredentials && req.method === 'POST') {
    const instance = await manageableSpace(user, spaceCredentials[1]); if (!instance) return sendJson(res, 403, { error: '无权管理该空间的接口凭证' })
    const input = await bodyJson(req); const name = String(input.name || '').trim(); const maxConcurrency = Number(input.maxConcurrency || 1)
    if (!name || !Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 100) return sendJson(res, 400, { error: '凭证名称或并发数无效' })
    const secret = `gyn_${randomBytes(24).toString('base64url')}`; const id = randomUUID()
    await store.createApiCredential({ id, instanceId: instance.id, name, keyPrefix: secret.slice(0,12), secretHash: store.apiKeyHash(secret), maxConcurrency,
      expiresAt: input.expiresAt || null, createdBy: user.id })
    await audit({ actorUserId: user.id, action: 'api_credential_create', targetInstanceId: instance.id, details: { credentialId: id, ip: clientIp(req) } })
    return sendJson(res, 201, { credential: (await store.listApiCredentials(instance.id)).find(item => item.id === id), secret })
  }
  const credentialGrant = path.match(/^\/api\/instances\/([^/]+)\/api-credentials\/([^/]+)\/grants$/)
  if (credentialGrant && req.method === 'PUT') {
    const instance = await manageableSpace(user, credentialGrant[1]); const credential = await store.apiCredentialById(credentialGrant[2]); const input = await bodyJson(req)
    if (!instance || !credential || credential.instanceId !== instance.id) return sendJson(res, 403, { error: '无权管理该接口凭证' })
    const release = await store.apiReleaseByDefinition(input.apiDefinitionId)
    const definition = await store.apiDefinitionById(input.apiDefinitionId)
    if (!release || release.retiredAt || !definition || definition.instanceId !== instance.id) return sendJson(res, 400, { error: '只能授权本空间当前有效的发布接口' })
    await store.setApiCredentialGrant(credential.id, release.id, user.id, input.enabled !== false)
    await audit({ actorUserId: user.id, action: input.enabled === false ? 'api_credential_revoke' : 'api_credential_grant', targetInstanceId: instance.id,
      details: { credentialId: credential.id, apiDefinitionId: definition.id, releaseId: release.id, ip: clientIp(req) } })
    return sendJson(res, 200, { credentials: await store.listApiCredentials(instance.id) })
  }
  const credentialSettings = path.match(/^\/api\/instances\/([^/]+)\/api-credentials\/([^/]+)$/)
  if (credentialSettings && req.method === 'PATCH') {
    const instance = await manageableSpace(user, credentialSettings[1]); const credential = await store.apiCredentialById(credentialSettings[2]); const input = await bodyJson(req)
    const maxConcurrency = Number(input.maxConcurrency || 1)
    if (!instance || !credential || credential.instanceId !== instance.id) return sendJson(res, 403, { error: '无权管理该接口凭证' })
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 100) return sendJson(res, 400, { error: '凭证并发数无效' })
    const updated = await store.updateApiCredential(credential.id, instance.id, { enabled: input.enabled !== false, maxConcurrency })
    await audit({ actorUserId: user.id, action: updated.enabled ? 'api_credential_enable' : 'api_credential_disable', targetInstanceId: instance.id,
      details: { credentialId: credential.id, maxConcurrency, ip: clientIp(req) } })
    return sendJson(res, 200, { credential: updated })
  }
  if (path === '/api/instances' && req.method === 'GET') {
    const instances = await store.listInstances(user)
    await Promise.all(instances.map(refreshInstanceStatus))
    return sendJson(res, 200, { instances })
  }
  const launch = path.match(/^\/api\/instances\/([^/]+)\/launch$/)
  if (launch && req.method === 'POST') {
    const instance = await store.instanceOwnedByUser(launch[1], user.id)
    if (!instance) return sendJson(res, 403, { error: '无权访问该实例' })
    const prepare = new URL(req.url, 'http://localhost').searchParams.get('prepare') === '1'
    await refreshInstanceStatus(instance, { currentRevision: prepare })
    if (prepare && instance.status === 'error') return sendJson(res, 502, { error: '无法读取空间部署状态，请在空间管理中检查' })
    if (instance.status === 'stopped' || instance.status === 'stopping') { await scaleInstance(instance, 1); return sendJson(res, 202, { starting: true }) }
    if (instance.status !== 'running') return sendJson(res, 202, { starting: true })
    markInstanceActive(instance.id)
    if (prepare) return sendJson(res, 200, { ready: true })
    await audit({ actorUserId: user.id, action: 'dsh_enter', targetInstanceId: instance.id, targetUserId: user.id, details: { runtimeVersion: instance.version, accessRole: instance.accessRole, ip: clientIp(req) } })
    return sendJson(res, 200, { location: '/' }, { 'set-cookie': `${ENTERPRISE_INSTANCE_COOKIE}=${instance.id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL / 1000}` })
  }
  const lifecycle = path.match(/^\/api\/instances\/([^/]+)\/(start|stop)$/)
  if (lifecycle && req.method === 'POST') {
    const instance = user.role === 'platform_admin' ? await store.instanceById(lifecycle[1]) : await store.instanceOwnedByUser(lifecycle[1], user.id)
    const allowed = instance && (user.role === 'platform_admin' || lifecycle[2] === 'start' || ['owner','operator'].includes(instance.accessRole))
    if (!allowed) return sendJson(res, 403, { error: '无权管理该空间' })
    const result = await scaleInstance(instance, lifecycle[2] === 'start' ? 1 : 0)
    await audit({
      actorUserId: user.id, action: `${user.role === 'platform_admin' ? 'admin_' : ''}instance_${lifecycle[2]}`,
      targetInstanceId: instance.id, targetUserId: user.id,
      details: { source: user.role === 'platform_admin' ? 'instance_management' : 'workspace', ip: clientIp(req) },
    })
    return sendJson(res, 202, { instance: result })
  }
  const canManageMcp = user.role === 'platform_admin' || user.mcpAdmin
  const mcpSyncStatus = path.match(/^\/api\/mcp-sync\/([0-9a-f-]{36})$/i)
  if (mcpSyncStatus && req.method === 'GET') {
    if (!canManageMcp) return sendJson(res, 403, { error: '需要 MCP 管理员权限' })
    const sync = await store.mcpSyncJob(mcpSyncStatus[1])
    return sync ? sendJson(res, 200, sync) : sendJson(res, 404, { error: '同步记录已过期，请查看空间状态后重试' })
  }
  if (path === '/api/mcp-calls' && req.method === 'GET') {
    if (!canManageMcp) return sendJson(res, 403, { error: '需要 MCP 管理员权限' })
    const params = new URL(req.url, 'http://localhost').searchParams
    const value = params.get('page') ?? '1'
    const page = Number(value)
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(page) || page < 1) {
      return sendJson(res, 400, { error: '页码无效' })
    }
    return sendJson(res, 200, await store.listMcpGatewayCalls(page, params.get('filter') === 'tools'))
  }
  if (path === '/api/mcp-servers' && req.method === 'GET') return sendJson(res, 200, { servers: await store.listMcpServers(), canManage: canManageMcp })
  if (path === '/api/mcp-servers' && req.method === 'POST') {
    if (!canManageMcp) return sendJson(res, 403, { error: '需要平台管理员或 MCP 管理员权限' })
    try {
      const value = mcpInput(await bodyJson(req))
      const created = { id: randomUUID(), ...value, createdBy: user.id }
      await store.createMcpServer(created)
      await audit({ actorUserId: user.id, action: 'mcp_create', details: { mcpServerId: created.id, serverName: created.serverName, ip: clientIp(req) } })
      return sendJson(res, 201, { server: await store.mcpServerById(created.id) })
    } catch (error) {
      if (error.code === '23505') return sendJson(res, 400, { error: 'serverName 已存在' })
      return sendJson(res, 400, { error: error.message })
    }
  }
  if (path === '/api/mcp-servers/discover' && req.method === 'POST') {
    if (!canManageMcp) return sendJson(res, 403, { error: '需要 MCP 管理员权限' })
    try {
      const input = await bodyJson(req)
      const saved = input.id ? await store.mcpServerById(input.id, true) : null
      const headers = input.headers?.trim() ? JSON.parse(input.headers) : saved?.headers || {}
      return sendJson(res, 200, await discoverMcpTools({ url: input.url, headers }))
    } catch { return sendJson(res, 400, { error: 'MCP 连接或工具发现失败，请检查地址与认证配置' }) }
  }
  const mcpServer = path.match(/^\/api\/mcp-servers\/([^/]+)$/)
  if (mcpServer && req.method === 'PATCH') {
    if (!canManageMcp) return sendJson(res, 403, { error: '需要平台管理员或 MCP 管理员权限' })
    const current = await store.mcpServerById(mcpServer[1], true)
    if (!current) return sendJson(res, 404, { error: 'MCP 服务不存在' })
    try {
      const input = await bodyJson(req)
      const value = mcpInput({ allowedTools: current.allowedTools, maxConcurrency: current.maxConcurrency, requestsPerMinute: current.requestsPerMinute, ...input }, true)
      const updated = await store.updateMcpServer(current.id, value)
      const spaces = await store.listMcpSpaces(current.id)

      await audit({ actorUserId: user.id, action: 'mcp_update', details: { mcpServerId: current.id, serverName: value.serverName, affectedSpaces: spaces.length, ip: clientIp(req) } })
      const syncId = randomUUID()
      const sync = { id: syncId, status: 'pending', name: updated.name, failedSpaces: [], pendingSpaces: 0 }
      await store.createMcpSyncJob(sync)
      void (async () => {
        // Let the gateway consume the new policy snapshot before reconnecting clients.
        if (MCP_GATEWAY_URL) await delay(5500)
        await Promise.all(spaces.map(async space => {
          try {
            if (space.status === 'stopped') { sync.pendingSpaces++; return }
            await applySpaceMcp(space, current.id)
          } catch {
            sync.failedSpaces.push(space.name || space.id)
          }
        }))
        sync.status = sync.failedSpaces.length ? 'error' : 'completed'
        await store.finishMcpSyncJob(sync)
      })().catch(async () => {
        sync.status = 'error'
        await store.finishMcpSyncJob(sync).catch(() => console.error('MCP 同步结果记录失败'))
      })
      return sendJson(res, 202, { server: updated, syncId })
    } catch (error) {
      if (error.code === '23505') return sendJson(res, 400, { error: 'serverName 已存在' })
      return sendJson(res, 400, { error: error.message })
    }
  }
  if (mcpServer && req.method === 'DELETE') {
    if (!canManageMcp) return sendJson(res, 403, { error: '需要平台管理员或 MCP 管理员权限' })
    const current = await store.mcpServerById(mcpServer[1])
    if (!current) return sendJson(res, 404, { error: 'MCP 服务不存在' })
    const spaces = await store.listMcpSpaces(current.id)
    if (spaces.length) return sendJson(res, 409, { error: '请先取消所有空间接入，再删除 MCP' })
    await store.deleteMcpServer(current.id)
    await audit({ actorUserId: user.id, action: 'mcp_delete', details: { mcpServerId: current.id, serverName: current.serverName, ip: clientIp(req) } })
    return sendJson(res, 200, { ok: true })
  }
  const mcpSpaces = path.match(/^\/api\/mcp-servers\/([^/]+)\/spaces$/)
  if (mcpSpaces && req.method === 'GET') {
    if (!canManageMcp) return sendJson(res, 403, { error: '需要平台管理员或 MCP 管理员权限' })
    return sendJson(res, 200, { spaces: await store.listMcpSpaces(mcpSpaces[1]) })
  }
  const networkSpace = path.match(/^\/api\/instances\/([^/]+)\/network-policy$/)
  if (networkSpace && ['GET','PUT'].includes(req.method)) {
    const instance = user.role === 'platform_admin' ? await store.instanceById(networkSpace[1]) : await manageableSpace(user, networkSpace[1])
    if (!instance) return sendJson(res,403,{error:'无权访问该空间'})
    if (req.method === 'GET') return sendJson(res,200,{...await store.spaceNetworkPolicy(instance.id),canManage:user.role==='platform_admin',isolationMode:EGRESS_MODE,isolationStatus:await spaceEgressState(instance)})
    if (user.role !== 'platform_admin') return sendJson(res,403,{error:'只有平台管理员可以修改网络白名单'})
    if (!instance.version.startsWith('0.2.1')) return sendJson(res,400,{error:'浏览器代理配置目前仅支持 0.2.1 空间'})
    let origins
    try { origins = networkRulesInput((await bodyJson(req)).allowedOrigins) } catch(error) { return sendJson(res,400,{error:error.message}) }
    await spaceMcpToken(instance)
    await store.setSpaceNetworkPolicy(instance.id,origins)
    const deploymentPath = `/apis/apps/v1/namespaces/${NAMESPACE}/deployments/dsh-${instance.slug}`
    const deployment = await k8sRequest('GET',deploymentPath)
    const containers = deployment.spec.template.spec.containers
    const container = containers.find(x=>x.name==='dsh')
    container.env = (container.env||[]).filter(x=>x.name!=='GUANYIN_BROWSER_PROXY_URL')
    container.env.push({name:'GUANYIN_BROWSER_PROXY_URL',valueFrom:{secretKeyRef:{name:`dsh-${instance.slug}`,key:'mcpProxyUrl'}}})
    const appliedContainers=EGRESS_MODE==='proxy'?withManagedEgress(deployment,`dsh-${instance.slug}`,egressBypassHosts()).spec.containers:containers
    await k8sRequest('PATCH',deploymentPath,{spec:{template:{metadata:{annotations:{'guanyin.io/network-policy-revision':String(Date.now())}},spec:{containers:appliedContainers}}}})
    await audit({actorUserId:user.id,action:'space_network_update',targetInstanceId:instance.id,details:{allowedOrigins:origins}})
    return sendJson(res,200,{allowedOrigins:origins,restarting:Number(deployment.spec.replicas||0)>0})
  }
  const spaceMcp = path.match(/^\/api\/instances\/([^/]+)\/mcp-bindings$/)
  if (spaceMcp && req.method === 'GET') {
    const instance = await manageableSpace(user, spaceMcp[1])
    if (!instance) return sendJson(res, 403, { error: '无权管理该空间的 MCP' })
    return sendJson(res, 200, { bindings: await store.listSpaceMcpBindings(instance.id) })
  }
  if (spaceMcp && req.method === 'PUT') {
    if (!canManageMcp) return sendJson(res, 403, { error: '需要 MCP 管理员授权' })
    const instance = await store.instanceById(spaceMcp[1]); const input = await bodyJson(req)
    const server = await store.mcpServerById(input.mcpServerId)
    if (!instance) return sendJson(res, 403, { error: '无权管理该空间的 MCP' })
    if (!server?.enabled) return sendJson(res, 400, { error: 'MCP 服务不存在或已停用' })
    await store.setSpaceMcpBinding(instance.id, server.id, user.id)
    const revision = await applySpaceMcp(instance)
    await audit({ actorUserId: user.id, action: 'space_mcp_connect', targetInstanceId: instance.id, details: { mcpServerId: server.id, serverName: server.serverName, revision, ip: clientIp(req) } })
    return sendJson(res, 200, { bindings: await store.listSpaceMcpBindings(instance.id), revision })
  }
  const removeSpaceMcp = path.match(/^\/api\/instances\/([^/]+)\/mcp-bindings\/([^/]+)$/)
  if (removeSpaceMcp && req.method === 'DELETE') {
    if (!canManageMcp) return sendJson(res, 403, { error: '需要 MCP 管理员授权' })
    const instance = await store.instanceById(removeSpaceMcp[1]); const server = await store.mcpServerById(removeSpaceMcp[2])
    if (!instance) return sendJson(res, 403, { error: '无权管理该空间的 MCP' })
    if (!server || !await store.removeSpaceMcpBinding(instance.id, server.id)) return sendJson(res, 404, { error: '空间未接入该 MCP' })
    const revision = await applySpaceMcp(instance)
    await audit({ actorUserId: user.id, action: 'space_mcp_disconnect', targetInstanceId: instance.id, details: { mcpServerId: server.id, serverName: server.serverName, revision, ip: clientIp(req) } })
    return sendJson(res, 200, { bindings: await store.listSpaceMcpBindings(instance.id), revision })
  }
  if (user.role !== 'platform_admin') return sendJson(res, 403, { error: '需要平台管理员权限' })
  if (path === '/api/admin/usage' && req.method === 'GET') {
    try { return sendJson(res, 200, await store.modelUsage(new URL(req.url, 'http://localhost').searchParams)) }
    catch (error) { return sendJson(res, 400, { error: error.message }) }
  }
  if(path==='/api/admin/model-providers/test-connection' && req.method==='POST') {
    const input=await bodyJson(req)
    let value
    try{value=modelProviderInput(input)}catch(error){return sendJson(res,400,{error:error.message})}
    let apiKey=value.apiKey
    if(value.config.authMode!=='none'&&!apiKey&&input.providerId){
      const existing=await store.modelProviderById(input.providerId)
      if(!existing)return sendJson(res,404,{error:'模型提供方不存在'})
      try{const secret=await k8sRequest('GET',`/api/v1/namespaces/${NAMESPACE}/secrets/guanyin-model-${existing.id}`);apiKey=Buffer.from(secret.data?.apiKey||'','base64').toString('utf8')}catch{return sendJson(res,400,{error:'无法读取已保存密钥，请重新填写或检查 Secret 权限'})}
    }
    if(value.config.authMode!=='none'&&!apiKey)return sendJson(res,400,{error:'请填写 API Key'})
    if (!['auto','chat','embedding'].includes(input.testMode || 'auto')) return sendJson(res,400,{error:'测试接口无效'})
    value.testMode = input.testMode
    if ((!input.testMode || input.testMode === 'auto') && KNOWLEDGE_ENABLED) {
      const cfg = await store.knowledge.settings()
      if (cfg.embeddingProvider === input.providerId && value.config.models[0].id === cfg.embeddingModel) value.testMode = 'embedding'
    }
    return sendJson(res,200,await testModelConnection(value,apiKey))
  }
  if (path === '/api/admin/model-providers' && req.method === 'GET') return sendJson(res,200,{providers:await store.listModelProviders()})
  const modelProvider=path.match(/^\/api\/admin\/model-providers\/([^/]+)$/)
  if ((path==='/api/admin/model-providers' && req.method==='POST') || (modelProvider && req.method==='PATCH')) {
    const input=await bodyJson(req)
    let value
    try{value=modelProviderInput(input)}catch(error){return sendJson(res,400,{error:error.message})}
    const existing=modelProvider?await store.modelProviderById(modelProvider[1]):null
    if(modelProvider&&!existing)return sendJson(res,404,{error:'模型提供方不存在'})
    if(existing&&existing.code!==value.code)return sendJson(res,400,{error:'提供方编码创建后不可修改'})
    if(!existing&&value.config.authMode==='api-key'&&!value.apiKey)return sendJson(res,400,{error:'使用 API Key 认证时需填写 API Key'})
    const id=existing?.id||randomUUID(),name=`guanyin-model-${id}`
    try {
      if(!existing)await store.saveModelProvider(id,value,user.id)
      if(value.config.authMode==='none')await k8sRequest('DELETE',`/api/v1/namespaces/${NAMESPACE}/secrets/${name}`).catch(error=>{if(error.statusCode!==404)throw error})
      else if(value.apiKey)await upsertResource('Secret',name,{apiVersion:'v1',kind:'Secret',metadata:{name,labels:{'guanyin.io/config':'model','guanyin.io/provider':id}},stringData:{apiKey:value.apiKey}})
      if(existing)await store.saveModelProvider(id,value,user.id)
      const sync=await synchronizeProviderSpaces(id)
      await audit({actorUserId:user.id,action:existing?'model_provider_update':'model_provider_create',details:{providerId:id,code:value.code,authMode:value.config.authMode,keyChanged:Boolean(value.apiKey),ip:clientIp(req)}})
      return sendJson(res,existing?200:201,{provider:await store.modelProviderById(id),sync})
    }catch(error){
      if(!existing){await store.deleteModelProvider(id,value.name).catch(()=>{});await k8sRequest('DELETE',`/api/v1/namespaces/${NAMESPACE}/secrets/${name}`).catch(()=>{})}
      return sendJson(res,400,{error:error.code==='23505'?'提供方编码已存在':'模型登记失败，请检查数据库及 Secret 权限；密钥不会回显'})
    }
  }
  if(modelProvider && req.method==='DELETE') {
    const input=await bodyJson(req)
    try{
      await requireDeletePermissions(k8sRequest, NAMESPACE, [['','secrets']])
      await store.deleteModelProvider(modelProvider[1],input.confirmName,async()=>{
        try{await k8sRequest('DELETE',`/api/v1/namespaces/${NAMESPACE}/secrets/guanyin-model-${modelProvider[1]}`)}catch(error){if(error.statusCode!==404)throw error}
      })
      await audit({actorUserId:user.id,action:'model_provider_delete',details:{providerId:modelProvider[1],ip:clientIp(req)}})
      return sendJson(res,200,{ok:true})
    }catch(error){return sendJson(res,409,{error:error.message})}
  }
  const providerSpaces=path.match(/^\/api\/admin\/model-providers\/([^/]+)\/spaces$/)
  if(providerSpaces&&req.method==='GET')return sendJson(res,200,{spaces:await store.modelProviderSpaces(providerSpaces[1])})
  const spaceModels=path.match(/^\/api\/admin\/instances\/([^/]+)\/models(?:\/(sync))?$/)
  if(spaceModels){
    const instance=await store.instanceById(spaceModels[1])
    if(!instance)return sendJson(res,404,{error:'空间不存在或正在删除'})
    if(req.method==='GET'&&!spaceModels[2])return sendJson(res,200,{config:await store.spaceModelConfig(instance.id),providers:await store.listModelProviders()})
    if(req.method==='PUT'&&!spaceModels[2]){
      try{await store.saveSpaceModelConfig(instance.id,await bodyJson(req))}catch(error){return sendJson(res,409,{error:error.message})}
      await audit({actorUserId:user.id,action:'space_models_update',targetInstanceId:instance.id,details:{ip:clientIp(req)}})
    }else if(!(req.method==='POST'&&spaceModels[2]))return sendJson(res,405,{error:'方法不支持'})
    try{const sync=await applySpaceModels(instance);return sendJson(res,200,{config:await store.spaceModelConfig(instance.id),sync})}
    catch{return sendJson(res,200,{config:await store.spaceModelConfig(instance.id),sync:{status:'error'}})}
  }
  if (path === '/api/admin/overview') { const data = await store.overview(new URL(req.url, 'http://localhost').searchParams.get('metadataOnly') === 'true'); return sendJson(res, 200, { ...data, users: data.users.map(publicUser), versions: DSH_VERSIONS }) }
  if (path === '/api/admin/users' && req.method === 'GET') {
    try {
      const result = await store.listAdminUsers(new URL(req.url, 'http://localhost').searchParams)
      return sendJson(res, 200, { ...result, users: result.users.map(publicUser) })
    } catch (error) { return sendJson(res, 400, { error: error.message }) }
  }
  if (path === '/api/admin/instances' && req.method === 'GET') {
    try {
      const params = new URL(req.url, 'http://localhost').searchParams
      const result = await store.listAdminInstances(params)
      await Promise.all(result.instances.map(refreshInstanceStatus))
      return sendJson(res, 200, await store.listAdminInstances(params))
    } catch (error) { return sendJson(res, 400, { error: error.message }) }
  }
  const memberCandidates = path.match(/^\/api\/admin\/instances\/([^/]+)\/member-candidates$/)
  if (memberCandidates && req.method === 'GET') {
    const instance = await store.instanceById(memberCandidates[1])
    if (!instance) return sendJson(res,404,{error:'空间不存在或正在删除'})
    try {
      const params = new URL(req.url,'http://localhost').searchParams
      params.set('tenantId',instance.tenantId); params.set('role','all'); params.set('status','true')
      const result = await store.listAdminUsers(params,{memberCandidates:true})
      return sendJson(res,200,{...result,users:result.users.map(publicUser)})
    } catch(error) { return sendJson(res,400,{error:error.message}) }
  }
  const instanceMembers = path.match(/^\/api\/admin\/instances\/([^/]+)\/members$/)
  if (instanceMembers && req.method === 'GET') {
    if (!await store.instanceById(instanceMembers[1])) return sendJson(res, 404, { error: '空间不存在' })
    return sendJson(res, 200, { members: await store.listInstanceMembers(instanceMembers[1]) })
  }
  if (instanceMembers && req.method === 'PUT') {
    const instance = await store.instanceById(instanceMembers[1]); const input = await bodyJson(req)
    const member = await store.userById(input.userId); const accessRole = ['owner','operator','member'].includes(input.accessRole) ? input.accessRole : undefined
    if (!instance || !member || !accessRole) return sendJson(res, 400, { error: '空间、用户或空间角色无效' })
    if (member.tenantId !== instance.tenantId) return sendJson(res, 400, { error: '只能绑定同一租户内的用户' })
    const currentMembers = await store.listInstanceMembers(instance.id)
    const current = currentMembers.find(item => item.id === member.id)
    if (current?.accessRole === 'owner' && accessRole !== 'owner') return sendJson(res, 400, { error: '不能直接降低负责人的权限，请先将另一名成员设为负责人' })
    await store.setInstanceMember(instance.id, member.id, accessRole)
    await audit({ actorUserId: user.id, action: 'space_member_set', targetInstanceId: instance.id, targetUserId: member.id, details: { accessRole, ip: clientIp(req) } })
    return sendJson(res, 200, { members: await store.listInstanceMembers(instance.id) })
  }
  const removeMember = path.match(/^\/api\/admin\/instances\/([^/]+)\/members\/([^/]+)$/)
  if (removeMember && req.method === 'DELETE') {
    const instance = await store.instanceById(removeMember[1]); const member = await store.userById(removeMember[2])
    if (!instance || !member) return sendJson(res, 404, { error: '空间或用户不存在' })
    if (!await store.removeInstanceMember(instance.id, member.id)) return sendJson(res, 400, { error: '空间负责人不能直接移除，请先指定新的负责人' })
    await audit({ actorUserId: user.id, action: 'space_member_remove', targetInstanceId: instance.id, targetUserId: member.id, details: { ip: clientIp(req) } })
    return sendJson(res, 200, { members: await store.listInstanceMembers(instance.id) })
  }
  const updateSpace = path.match(/^\/api\/admin\/instances\/([^/]+)$/)
  if (updateSpace && req.method === 'DELETE') {
    const instance = await store.instanceById(updateSpace[1], true)
    if (!instance) return sendJson(res, 404, { error: '空间不存在或已删除' })
    const input = await bodyJson(req)
    if (input.confirmName !== instance.name || input.deleteData !== false) return sendJson(res, 400, { error: '请输入完整空间名称并确认保留 PVC 数据' })
    if (deletingSpaces.has(instance.id)) return sendJson(res, 409, { error: '空间删除正在进行，请稍候' })
    deletingSpaces.add(instance.id)
    try {
      await requireDeletePermissions(k8sRequest, NAMESPACE, [['apps','deployments'],['','services'],['','secrets'],['','configmaps']])
      await store.beginSpaceDeletion(instance.id)
      await audit({ actorUserId: user.id, action: 'space_delete_requested', targetInstanceId: instance.id, details: { name: instance.name, deleteData: false, ip: clientIp(req) } })
      await mcpSyncQueues.get(instance.id)?.catch(() => {})
      await modelSyncQueues.get(instance.id)?.catch(() => {})
      await removeSpaceResources(instance, { namespace: NAMESPACE, request: k8sRequest })
      await store.finishSpaceDeletion(instance.id)
      await audit({ actorUserId: user.id, action: 'space_delete', targetInstanceId: instance.id, details: { name: instance.name, deleteData: false, ip: clientIp(req) } })
      return sendJson(res, 200, { ok: true })
    } catch (error) {
      return sendJson(res, 409, { error: error.message })
    } finally { deletingSpaces.delete(instance.id) }
  }
  if (updateSpace && req.method === 'PATCH') {
    const instance = await store.instanceById(updateSpace[1]); const input = await bodyJson(req)
    const name = String(input.name || '').trim(); const timeout = idleTimeout(input.idleTimeoutMinutes)
    if (!instance) return sendJson(res, 404, { error: '空间不存在' })
    if (!name || timeout === undefined) return sendJson(res, 400, { error: '空间名称或休眠规则无效' })
    const updated = await store.updateInstanceSettings(instance.id, { name, idleTimeoutMinutes: timeout })
    await audit({ actorUserId: user.id, action: 'space_update', targetInstanceId: instance.id, details: { before: { name: instance.name, idleTimeoutMinutes: instance.idleTimeoutMinutes }, after: { name, idleTimeoutMinutes: timeout }, ip: clientIp(req) } })
    return sendJson(res, 200, { instance: updated })
  }
  if (path === '/api/admin/audit-logs' && req.method === 'GET') {
    const url = new URL(req.url, 'http://localhost')
    try { return sendJson(res, 200, await store.listAuditLogs({ limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset'), user: url.searchParams.get('user') || '', space: url.searchParams.get('space') || '' })) }
    catch (error) { return sendJson(res, 400, { error: error.message }) }
  }
  const userAudit = path.match(/^\/api\/admin\/users\/([^/]+)\/audit-logs$/)
  if (userAudit && req.method === 'GET') {
    if (!await store.userById(userAudit[1])) return sendJson(res, 404, { error: '用户不存在' })
    const url = new URL(req.url, 'http://localhost')
    return sendJson(res, 200, await store.listAuditLogs({ userId: userAudit[1], limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset') }))
  }
  const impersonate = path.match(/^\/api\/admin\/instances\/([^/]+)\/impersonate$/)
  if (impersonate && req.method === 'POST') {
    const instance = await store.instanceById(impersonate[1])
    if (!instance) return sendJson(res, 404, { error: '实例不存在' })
    const prepare = new URL(req.url, 'http://localhost').searchParams.get('prepare') === '1'
    await refreshInstanceStatus(instance, { currentRevision: prepare })
    if (instance.status === 'stopped' || instance.status === 'stopping') {
      await scaleInstance(instance, 1)
      await audit({ actorUserId: user.id, action: 'admin_instance_start', targetInstanceId: instance.id, details: { source: 'admin_impersonation', ip: clientIp(req) } })
      return sendJson(res, 202, { starting: true, message: '空间已唤醒，正在启动，请等待运行中后再次进入' })
    }
    if (instance.status === 'starting' || instance.status === 'provisioning') return sendJson(res, 202, { starting: true, message: '空间正在启动，请等待运行中后再次进入' })
    if (instance.status !== 'running') return sendJson(res, 409, { error: '实例尚未就绪，请先启动并等待运行中' })
    if (prepare) {
      markInstanceActive(instance.id)
      return sendJson(res, 200, { ready: true })
    }
    await audit({ actorUserId: user.id, action: 'admin_impersonation_start', targetInstanceId: instance.id, details: { source: 'space_management', ip: clientIp(req) } })
    await store.grantAdminAccess(cookies(req).sessionToken, instance.id, Date.now() + SESSION_TTL)
    markInstanceActive(instance.id)
    return sendJson(res, 200, { location: '/', warning: `您正在以平台管理员身份代入访问空间 ${instance.name}` }, { 'set-cookie': `${ENTERPRISE_INSTANCE_COOKIE}=${instance.id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL / 1000}` })
  }
  if (path === '/api/admin/tenants' && req.method === 'POST') {
    const input = await bodyJson(req); const code = safeName(input.code)
    if (!input.name || !code) return sendJson(res, 400, { error: '租户名称或编码无效/重复' })
    const tenant = { id: randomUUID(), name: String(input.name).trim(), code, createdAt: new Date().toISOString() }
    try { return sendJson(res, 201, { tenant: await store.createTenant(tenant) }) } catch (error) { if (error.code === '23505') return sendJson(res, 400, { error: '租户编码已存在' }); throw error }
  }
  if (path === '/api/admin/users' && req.method === 'POST') {
    const input = await bodyJson(req); const username = safeName(input.username)
    if (!username || String(input.password || '').length < 8 || !await store.tenantExists(input.tenantId)) return sendJson(res, 400, { error: '用户信息无效；密码至少 8 位且用户名不能重复' })
    const created = { id: randomUUID(), username, displayName: String(input.displayName || username).trim(), role: input.role === 'tenant_admin' ? 'tenant_admin' : 'member', tenantId: input.tenantId, passwordHash: hashPassword(input.password), enabled: true, createdAt: new Date().toISOString() }
    try {
      const createdUser = await store.createUser(created)
      await audit({ actorUserId: user.id, action: 'user_create', targetUserId: createdUser.id, details: { role: createdUser.role, tenantId: createdUser.tenantId, ip: clientIp(req) } })
      return sendJson(res, 201, { user: publicUser(createdUser) })
    } catch (error) { if (error.code === '23505') return sendJson(res, 400, { error: '用户名已存在' }); throw error }
  }
  const updateUser = path.match(/^\/api\/admin\/users\/([^/]+)$/)
  if (updateUser && req.method === 'DELETE') {
    const input = await bodyJson(req)
    try {
      const target = await store.deleteUser(updateUser[1], input.confirmName)
      await audit({ actorUserId: user.id, action: 'user_delete', targetUserId: target.id, details: { username: target.username, ip: clientIp(req) } })
      return sendJson(res, 200, { ok: true })
    } catch (error) { return sendJson(res, 409, { error: error.message }) }
  }
  const editTenant = path.match(/^\/api\/admin\/tenants\/([^/]+)$/)
  if (editTenant && req.method === 'PATCH') {
    const target = await store.tenantById(editTenant[1]), input = await bodyJson(req)
    if (!target) return sendJson(res, 404, { error: '租户不存在' })
    const name = String(input.name || '').trim(), code = safeName(input.code)
    if (!name || !code) return sendJson(res, 400, { error: '租户名称或编码无效' })
    if (target.code === 'default' && code !== 'default') return sendJson(res, 400, { error: '默认租户编码不能修改' })
    try {
      const tenant = await store.updateTenant(target.id, { name, code })
      if (!tenant) return sendJson(res, 404, { error: '租户已删除' })
      await audit({ actorUserId: user.id, action: 'tenant_update', details: { tenantId: target.id, before: target, after: tenant, ip: clientIp(req) } })
      return sendJson(res, 200, { tenant })
    } catch (error) { if (error.code === '23505') return sendJson(res, 400, { error: '租户编码已存在（包括历史已删除租户）' }); throw error }
  }
  if (editTenant && req.method === 'DELETE') {
    const input = await bodyJson(req)
    try {
      const tenant = await store.deleteTenant(editTenant[1], input.confirmName)
      await audit({ actorUserId: user.id, action: 'tenant_delete', details: { tenantId: tenant.id, name: tenant.name, code: tenant.code, ip: clientIp(req) } })
      return sendJson(res, 200, { ok: true })
    } catch (error) { return sendJson(res, 409, { error: error.message }) }
  }
  if (updateUser && req.method === 'PATCH') {
    const target = await store.userById(updateUser[1]); const input = await bodyJson(req)
    if (!target) return sendJson(res, 404, { error: '用户不存在' })
    if (target.role === 'platform_admin') return sendJson(res, 400, { error: '平台管理员资料暂不在此处修改' })
    const role = input.role === 'tenant_admin' ? 'tenant_admin' : 'member'
    const displayName = String(input.displayName || '').trim()
    if (!displayName || !await store.tenantExists(input.tenantId)) return sendJson(res, 400, { error: '用户名称或租户无效' })
    const checked = value => value === true || value === 'true'
    const updated = await store.updateUser(target.id, {
      displayName, role, tenantId: input.tenantId, enabled: checked(input.enabled),
      mcpAdmin: checked(input.mcpAdmin), apiAdmin: checked(input.apiAdmin), knowledgeAdmin: checked(input.knowledgeAdmin),
      appAdmin: input.appAdmin === undefined ? undefined : checked(input.appAdmin),
    })
    const profile = ({ displayName, role, tenantId, enabled, mcpAdmin, apiAdmin, knowledgeAdmin, appAdmin }) =>
      ({ displayName, role, tenantId, enabled, mcpAdmin, apiAdmin, knowledgeAdmin, appAdmin })
    await audit({ actorUserId: user.id, action: 'user_update', targetUserId: target.id,
      details: { before: profile(target), after: profile(updated), ip: clientIp(req) } })
    return sendJson(res, 200, { user: publicUser(updated) })
  }
  const resetPassword = path.match(/^\/api\/admin\/users\/([^/]+)\/reset-password$/)
  if (resetPassword && req.method === 'POST') {
    const target = await store.userById(resetPassword[1])
    if (!target) return sendJson(res, 404, { error: '用户不存在' })
    if (target.role === 'platform_admin') return sendJson(res, 400, { error: '平台管理员密码暂不在此处初始化' })
    const password = temporaryPassword()
    await store.resetUserPassword(target.id, hashPassword(password))
    await audit({ actorUserId: user.id, action: 'user_password_reset', targetUserId: target.id, details: { sessionsRevoked: true, ip: clientIp(req) } })
    return sendJson(res, 200, { temporaryPassword: password })
  }
  if (path === '/api/admin/instances' && req.method === 'POST') {
    const input = await bodyJson(req); const displayName = String(input.name || '').trim(); const slugBase = safeName(displayName) || 'workspace'; const timeout = idleTimeout(input.idleTimeoutMinutes)
    if (!displayName || !await store.tenantExists(input.tenantId) || timeout === undefined) return sendJson(res, 400, { error: '空间名称、租户或休眠规则无效' })
    const requestedVersion = String(input.version || DSH_VERSION)
    let selectedVersion
    try { selectedVersion = versionForCreation(DSH_VERSIONS, requestedVersion) } catch (error) { return sendJson(res, 400, { error: error.message }) }
    const instance = { id: randomUUID(), name: displayName, slug: `${slugBase}-${randomBytes(3).toString('hex')}`, version: selectedVersion.id, image: selectedVersion.image, tenantId: input.tenantId, status: 'provisioning', idleTimeoutMinutes: timeout, createdAt: new Date().toISOString() }
    await store.createInstance(instance)
    try {
      await provision(instance); instance.status = 'starting'; await store.updateInstance(instance.id, { status: instance.status })
      void syncSpaceMcpWhenReady(instance).catch(error => console.error(`failed to initialize MCP for ${instance.id}:`, error))
      await audit({ actorUserId: user.id, action: 'space_create', targetInstanceId: instance.id, details: { version: instance.version, tenantId: instance.tenantId, idleTimeoutMinutes: timeout, ip: clientIp(req) } })
      return sendJson(res, 201, { instance })
    }
    catch (error) { instance.status = 'error'; instance.error = error.message; await store.updateInstance(instance.id, { status: instance.status, error: instance.error }); return sendJson(res, 500, { error: error.message, instance }) }
  }
  return sendJson(res, 404, { error: '接口不存在' })
}

async function staticFile(req, res, path, headers = {}) {
  const file = path === '/console' || path === '/console/' ? 'index.html' : path.slice(1)
  if (file.includes('..')) return sendJson(res, 404, { error: 'not found' })
  try {
    const content = await readFile(join(PUBLIC_DIR, file))
    const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png' }
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers })
    res.end(content)
  } catch { sendJson(res, 404, { error: 'not found' }) }
}

async function selectedInstance(req) {
  const user = await currentUser(req)
  if (!user || requiresPasswordChange(user)) return undefined
  const instanceId = cookies(req).instanceId
  if (!/^[0-9a-f-]{36}$/i.test(instanceId || '')) return undefined
  const owned = await store.instanceOwnedByUser(instanceId, user.id)
  if (owned) return { ...owned, impersonated: false }
  if (user.role === 'platform_admin' && await store.hasAdminAccess(cookies(req).sessionToken, instanceId)) {
    const instance = await store.instanceById(instanceId)
    return instance ? { ...instance, accessRole: 'platform_admin', impersonated: true } : undefined
  }
  return undefined
}

async function proxyHttp(req, res, instance, user) {
  markInstanceActive(instance.id)
  let promptBody, deletionAudit
  try {
    promptBody = await auditPromptBeforeForward(req, { user, instance, save: store.createAuditLog, ip: clientIp(req) })
    deletionAudit = await auditSessionDelete(req, { user, instance, save: store.createAuditLog, complete: store.completeSessionDeletionAudit, ip: clientIp(req), log: message => console.error(message) })
    if (deletionAudit) promptBody = deletionAudit.body
  }
  catch (error) {
    if (error instanceof PromptAuditError || error instanceof SessionDeleteAuditError) return sendJson(res, error.status, { error: error.message })
    return sendJson(res, 400, { error: '请求读取失败，操作尚未提交' })
  }
  // DSH validates Origin against Host for its privileged /api RPC methods.
  // Preserve the browser-facing authority so settings, models and image-baked
  // management plugins keep the same-origin identity seen by the browser.
  const identity = createIdentityToken({ user, instance, impersonated: instance.impersonated }, await instanceExtensionToken(instance))
  const headers = { ...withoutControlPlaneCookies(withoutInboundIdentityHeaders(req.headers)), host: req.headers.host || PUBLIC_HOSTS.split(',')[0], 'x-guanyin-identity': identity }
  if (promptBody !== undefined) {
    delete headers['transfer-encoding']
    headers['content-length'] = promptBody.length
  }
  const upstream = http.request({ hostname: `dsh-${instance.slug}.${NAMESPACE}.svc.cluster.local`, port: 3080, path: req.url, method: req.method, headers }, upstreamRes => {
    const forward = () => { res.writeHead(upstreamRes.statusCode, upstreamRes.headers); upstreamRes.pipe(res) }
    if (deletionAudit) void deletionAudit.finish(upstreamRes.statusCode).then(forward)
    else forward()
  })
  upstream.on('error', error => {
    const reply = () => sendJson(res, 502, { error: `DSH 实例暂不可用：${error.message}` })
    if (deletionAudit) void deletionAudit.finish().then(reply)
    else reply()
  })
  if (promptBody !== undefined) upstream.end(promptBody)
  else req.pipe(upstream)
}

const server = http.createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname
    const workbench = path.match(/^\/workspace-apps\/([0-9a-f-]{36})\/$/i)
    if (workbench && req.method === 'GET') {
      const user = await currentUser(req)
      if (!user) return redirect(res, '/login?returnTo=' + encodeURIComponent(req.url))
      if (requiresPasswordChange(user)) return redirect(res, '/console?returnTo=' + encodeURIComponent(req.url))
      const instance = user.role === 'platform_admin'
        ? await store.instanceById(workbench[1]) : await store.instanceOwnedByUser(workbench[1], user.id)
      if (!instance) return sendJson(res, 404, { error: '空间不存在或未授权' })
      const app = new URL(req.url, 'http://localhost').searchParams.get('app')
      return redirect(res, app && /^[0-9a-f-]{36}$/i.test(app)
        ? '/console?app=' + encodeURIComponent(app) : '/console?appSpace=' + encodeURIComponent(instance.id))
    }
    if (/^\/light-app\/[0-9a-f-]{36}\/(?:preview\/)?$/i.test(path) && req.method === 'GET') {
      return await staticFile(req, res, '/app-light-view.html', {
        'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src data:; font-src data:; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'referrer-policy': 'no-referrer',
      })
    }
    if (path.startsWith('/app-libs/')) return await serveLibrary(req, res, path.slice('/app-libs/'.length))
    if (path === '/app-light-view.html' || path === '/app-light-workspace.html') return sendJson(res, 404, { error: 'Not found' })
    if (path.startsWith('/__guanyin/models')) return sendJson(res,404,{error:'Not found'})
    if (path === '/healthz') return sendJson(res, 200, { ok: true })
    if (path === '/readyz') { await store.health(); return sendJson(res, 200, { ok: true }) }
    if (path === '/api/license/status' || path === '/api/license/activate') return await api(req, res, path)
    if (path === '/login' || path === '/console' || path === '/console/' || path.startsWith('/app') || path === '/lifecycle.css' || path === '/guanyin-logo.png') return await staticFile(req, res, path === '/login' ? '/console/' : path)
    const license = await licenseStatus()
    if (!license.valid) return path === '/api' || path.startsWith('/api/') || path.startsWith('/openapi/') || path.startsWith('/internal/')
      ? sendJson(res, 403, { error: license.message, code: license.code })
      : redirect(res, '/login')
    const usageIngest = path.match(/^\/internal\/usage\/([0-9a-f-]{36})$/)
    if (usageIngest) {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' })
      const instance = await store.instanceById(usageIngest[1])
      if (!instance) return sendJson(res, 404, { error: 'Not found' })
      const expected = await instanceExtensionToken(instance)
      if (!sameSecret(String(req.headers['x-guanyin-token'] || ''), expected)) return sendJson(res, 403, { error: 'Forbidden' })
      try { return sendJson(res, 200, { ok: true, accepted: await store.recordModelUsage(instance, (await bodyJson(req)).events) }) }
      catch (error) { return sendJson(res, 400, { error: error.message }) }
    }
    if(path==='/internal/mcp/knowledge')return KNOWLEDGE_ENABLED ? apiBuilderMcp(req,res,true) : sendJson(res,404,{error:'Not found'})
    if (path === '/internal/mcp/api-builder') return await apiBuilderMcp(req, res)
    if (path.startsWith('/openapi/v1/')) return await openApi(req, res, path)
    // DSH owns /api as its RPC carrier.  The control plane owns only its
    // explicit sub-routes; everything else is allowed through to the selected
    // image so image-baked settings/plugins/skills/MCP remain functional.
    const controlApi = path === '/api/light-apps' || path.startsWith('/api/light-apps/') || path.startsWith('/api/knowledge') || path === '/api/change-password' || path === '/api/login' || path === '/api/logout' || path === '/api/me' || path === '/api/instances'
      || /^\/api\/instances\/[^/]+\/(launch|start|stop)$/.test(path)
      || /^\/api\/instances\/[^/]+\/mcp-bindings(?:\/[^/]+)?$/.test(path)
      || /^\/api\/instances\/[^/]+\/api-credentials(?:\/[^/]+(?:\/grants)?)?$/.test(path)
      || /^\/api\/instances\/[^/]+\/network-policy$/.test(path)
      || path.startsWith('/api/mcp-sync/') || path.startsWith('/api/mcp-servers') || path === '/api/mcp-calls'
      || path.startsWith('/api/api-definitions') || path.startsWith('/api/api-runs/') || path.startsWith('/api/api-builder/') || path === '/api/api-catalog'
      || path.startsWith('/api/admin/')
    if (controlApi) return await api(req, res, path)
    const user = await currentUser(req)
    if (!user) return path === '/api' || path.startsWith('/api/')
      ? sendJson(res, 401, { error: '登录已失效，请重新登录观因企业版', code: 'AUTH_REQUIRED' })
      : redirect(res, '/login')
    if (requiresPasswordChange(user)) return path.startsWith('/api') ? sendJson(res, 403, { error: '请先修改密码', code: 'PASSWORD_CHANGE_REQUIRED' }) : redirect(res, '/console')
    if (path === '/' && !cookies(req).instanceId) return redirect(res, '/console')
    const instance = await selectedInstance(req)
    if (!instance) return path === '/api' || path.startsWith('/api/')
      ? sendJson(res, 403, { error: '请先选择工作空间' })
      : redirect(res, '/console')
    return await proxyHttp(req, res, instance, user)
  } catch (error) {
    console.error('control-plane request failed', { method: req.method, path: req.url?.split('?')[0], code: error.code || error.name, message: error.message })
    if (isDevelopment) console.error(error)
    sendJson(res, 500, { error: '服务器内部错误' })
  }
})

server.on('upgrade', async (req, socket, head) => {
  if (!(await licenseStatus()).valid) return socket.destroy()
  const instance = await selectedInstance(req)
  if (!instance) return socket.destroy()
  const user = await currentUser(req)
  if (!user) return socket.destroy()
  markInstanceActive(instance.id)
  let identity
  try { identity = createIdentityToken({ user, instance, impersonated: instance.impersonated }, await instanceExtensionToken(instance)) }
  catch { return socket.destroy() }
  const upstream = net.connect(3080, `dsh-${instance.slug}.${NAMESPACE}.svc.cluster.local`, () => {
    const headers = Object.entries({ ...withoutControlPlaneCookies(withoutInboundIdentityHeaders(req.headers)), 'x-guanyin-identity': identity }).map(([key, value]) => `${key}: ${value}`).join('\r\n')
    upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${headers}\r\n\r\n`)
    if (head.length) upstream.write(head)
    socket.pipe(upstream).pipe(socket)
  })
  upstream.on('error', () => socket.destroy())
})

await store.initialize({ adminUsername: process.env.BOOTSTRAP_ADMIN_USER || 'admin', adminPasswordHash: hashPassword(process.env.BOOTSTRAP_ADMIN_PASSWORD || 'Guanyin@2026') })
if(KNOWLEDGE_ENABLED){
 store.knowledge.models=lightModels
 if(process.env.KNOWLEDGE_WORKER_MODE!=='external'){const knowledgeTimer=setInterval(()=>{void store.knowledge.tick().catch(()=>console.error('knowledge worker unavailable'))},3000);knowledgeTimer.unref()}
}
const apiRunWorker = new ApiRunWorker({ store, adapterFor: adapterForRun, ensureInstanceReady: ensureApiInstanceReady })
apiRunWorker.start()
server.listen(PORT, '0.0.0.0', () => console.log(`Guanyin control plane listening on ${PORT}`))

// Reconcile image-baked management MCPs after an upgrade. Calls are
// idempotent; sleeping spaces are skipped and receive them on their next start.
setTimeout(async () => {
  for (const instance of await store.listAllInstances()) {
    if (!instance.image && !DSH_VERSIONS.some(version => version.id === instance.version)) continue
    try { await Promise.all([applySpaceMcp(instance), applySpaceModels(instance)]) } catch (error) { console.error(`failed to reconcile MCP for ${instance.id}:`, error) }
  }
}, 3_000 + Math.floor(Math.random() * 2_000)).unref()

const modelSyncReconciler = createModelSyncReconciler({
  list: store.listPendingModelSyncInstances, apply: applySpaceModels,
  isQueued: id => modelSyncQueues.has(id), log: message => console.error(message),
})
const purgeExpiredLogs = () => Promise.all([
  store.purgeModelUsage().catch(() => console.error('用量保留期清理失败')),
  store.purgeMcpGatewayCalls().catch(error=>console.error('MCP 调用记录保留期清理失败:', error.message)),
  store.purgeAuditLogs().catch(() => console.error('审计日志保留期清理失败')),
])
void purgeExpiredLogs()
const egressTimer=setInterval(()=>{void ensureManagedEgress().catch(error=>console.error('网络策略协调失败:',error.message))},30000)
egressTimer.unref()
void ensureManagedEgress().catch(error=>console.error('网络策略初始化失败:',error.message))
const usageRetentionTimer = setInterval(() => { void purgeExpiredLogs() }, 3_600_000)
usageRetentionTimer.unref()
const modelSyncTimer = setInterval(() => {
  void modelSyncReconciler.tick().catch(() => console.error('模型自动同步扫描失败，下轮重试'))
}, 15_000)
modelSyncTimer.unref()

setInterval(async () => {
  try {
    for (const instance of await store.claimIdleInstances()) await scaleInstance(instance, 0)
  } catch (error) { console.error('idle instance reconciliation failed', error) }
}, 60_000).unref()

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
  apiRunWorker.stop()
  clearInterval(usageRetentionTimer)
  clearInterval(modelSyncTimer)
  modelSyncReconciler.stop()
  server.close(async () => { await store.close(); process.exit(0) })
  setTimeout(() => process.exit(1), 10_000).unref()
})
