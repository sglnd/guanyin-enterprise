import { libraryNames, libraryDetails, libraryCatalog, selectLibraries } from './light-app-libraries.mjs'
import { developmentGuide, guideTools, readGuide, templates } from './light-app-guide.mjs'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const operationName = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/
const toolName = /^[A-Za-z0-9_.:-]{1,128}$/
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const fail = (status, message) => { throw Object.assign(new Error(message), { status }) }

export function lightAppDevelopmentFailure(error, stage) {
  const code = error.code || error.cause?.code || error.name
  if (stage === 'session' && (code === 'DSH_AUTH_PENDING' || code === 'ECONNREFUSED' || error.httpStatus === 503)) {
    return { starting: true }
  }
  if (error.dshMethod && error.httpStatus === 405) {
    return { status: 409, message: '应用所属空间缺少开发会话接口，请将该空间升级到 观因企业版 DSH 0.2.1-rc.3-gy.ent.12 或兼容版本后重试' }
  }
  if (error.dshMethod && error.httpStatus === 404) {
    return { status: 502, message: '空间的开发会话接口不可用，请核对该空间的 DSH 镜像版本及内部认证配置' }
  }
  const message = stage === 'prompt'
    ? '开发会话已创建，空间未能接收开发需求。请检查空间的模型配置或稍后重试'
    : '空间未能准备开发会话，请查看控制台日志中的 DSH 调用阶段及错误码后重试'
  return { status: 502, message }
}

const starter = {
  'index.html': `<main class="page">
  <header>
    <h1>材料清单查询</h1>
    <p>输入产品编号，查看对应的申请材料。</p>
  </header>
  <form id="search">
    <label for="product">产品编号</label>
    <div class="search-row">
      <input id="product" name="product" required placeholder="例如 A001">
      <button type="submit">查询材料</button>
    </div>
  </form>
  <section class="results" aria-labelledby="result-title">
    <h2 id="result-title">查询结果</h2>
    <p id="status" role="status">输入产品编号开始查询。</p>
    <ul id="items"></ul>
  </section>
</main>`,
  'style.css': `* { box-sizing: border-box; }
body { margin: 0; background: #f5f7f6; color: #192520; font: 15px/1.6 system-ui, sans-serif; }
.page { max-width: 740px; margin: 0 auto; padding: clamp(20px, 5vw, 44px); }
h1, h2, p { margin: 0; }
h1 { font-size: clamp(24px, 5vw, 34px); }
header p, #status { color: #596761; }
form, .results { margin-top: 20px; padding: 18px; border: 1px solid #dce3df; border-radius: 12px; background: #fff; }
label { display: block; margin-bottom: 8px; font-weight: 650; }
.search-row { display: flex; gap: 8px; }
input, button { min-height: 42px; border-radius: 8px; padding: 8px 12px; font: inherit; }
input { flex: 1; min-width: 0; border: 1px solid #b8c5be; }
button { border: 1px solid #b52f28; background: #b52f28; color: #fff; white-space: nowrap; cursor: pointer; }
button:disabled { opacity: .6; cursor: wait; }
h2 { font-size: 17px; margin-bottom: 8px; }
ul { padding-left: 24px; overflow-wrap: anywhere; white-space: pre-wrap; }
ul:empty { display: none; }`,
  'app.js': `const search = document.querySelector('#search');
const status = document.querySelector('#status');
const items = document.querySelector('#items');
search.addEventListener('submit', async event => {
  event.preventDefault();
  const product = new FormData(search).get('product').trim();
  if (!product) {
    status.textContent = '请输入产品编号。';
    return;
  }
  const button = search.querySelector('button');
  button.disabled = true;
  items.replaceChildren();
  status.textContent = '正在查询…';
  try {
    const result = await guanyin.call('materials', { product });
    const rows = Array.isArray(result) ? result : Array.isArray(result?.items) ? result.items : result == null ? [] : [result];
    status.textContent = rows.length ? '找到 ' + rows.length + ' 条结果。' : '未查到对应材料。';
    for (const row of rows) {
      const item = document.createElement('li');
      item.textContent = typeof row === 'string' ? row : row?.name || row?.text || JSON.stringify(row, null, 2);
      items.append(item);
    }
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});`,
}

export function lightAppFiles(value) {
  if (!object(value) || typeof value['index.html'] !== 'string' || !value['index.html'].trim()) fail(400, '需要 index.html')
  const files = {}
  for (const [name, content] of Object.entries(value)) {
    if (!Object.hasOwn(starter, name) || typeof content !== 'string') fail(400, '仅支持 index.html、style.css 和 app.js')
    files[name] = content
  }
  if (Buffer.byteLength(JSON.stringify(files)) > 256 * 1024) fail(413, '应用文件最多 256 KiB')
  return files
}

function conflict() { fail(409, '草稿或配置已更新，请刷新后重试') }
function validRevision(value) {
  if (!Number.isInteger(value) || value < 1 || value >= 2147483647) fail(400, '版本号无效')
  return value
}
function validId(value) { return typeof value === 'string' && uuid.test(value) }

async function checkTarget(platform, app, target) {
  if (target.instanceId !== app.instance_id) fail(403, '只能调用应用所属空间的能力')
  const source = await platform.instanceById(app.instance_id)
  if (!source || source.tenantId !== app.tenant_id) fail(403, '能力来源空间不可用')
  if (target.kind === 'mcp') {
    const bindings = await platform.listSpaceMcpBindings(source.id)
    if (!bindings.some(b => b.id === target.serverId && b.enabled && b.allowedTools?.includes(target.tool))) {
      fail(403, '工具已撤权或不在来源空间的显式工具白名单中')
    }
  } else if (target.kind === 'api') {
    if (!await platform.appApiInvocation(source.id, target.releaseId)) fail(403, '所属空间的接口版本已下线或不可用')
  } else if (target.kind === 'skills') {
    if (!source.version?.startsWith('0.2.1')) fail(403, '该空间运行版本不支持 Skill 清单接口')
  } else {
    const config = await platform.spaceModelConfig(source.id)
    const provider = await platform.modelProviderById(target.providerId)
    if (!config.providerIds.includes(target.providerId) || !provider?.enabled ||
        provider.config.api !== 'openai-completions' || !provider.config.models.some(model => model.id === target.model)) {
      fail(403, '模型已撤权或不可用')
    }
  }
  return source
}

async function normalizeOperations(platform, app, requested, probe) {
  if (!object(requested) || Object.keys(requested).length > 10) fail(400, '最多登记 10 个操作')
  const operations = Object.create(null)
  for (const [name, valueEntry] of Object.entries(requested)) {
    if (!operationName.test(name) || !object(valueEntry) || !validId(valueEntry.instanceId)) fail(400, '操作名称或来源空间无效')
    const entry = { kind: valueEntry.kind, instanceId: valueEntry.instanceId }
    if (entry.kind === 'mcp' && validId(valueEntry.serverId) &&
        typeof valueEntry.tool === 'string' && toolName.test(valueEntry.tool)) {
      Object.assign(entry, { serverId: valueEntry.serverId, tool: valueEntry.tool })
    } else if (entry.kind === 'model' && validId(valueEntry.providerId) &&
        typeof valueEntry.model === 'string' && valueEntry.model.length <= 200 &&
        typeof valueEntry.instruction === 'string' && valueEntry.instruction.trim() && valueEntry.instruction.length <= 4000) {
      Object.assign(entry, { providerId: valueEntry.providerId, model: valueEntry.model, instruction: valueEntry.instruction })
    } else if (entry.kind === 'api' && validId(valueEntry.releaseId)) {
      entry.releaseId = valueEntry.releaseId
    } else if (entry.kind !== 'skills') fail(400, '操作配置无效')
    const source = await checkTarget(platform, app, entry)
    if (probe && entry.kind === 'mcp') await probe(entry, source)
    operations[name] = entry
  }
  return operations
}

const librarySchema = { type: 'array', items: { type: 'string', enum: libraryNames }, uniqueItems: true,
  description: '可选。按需选择离线组件，省略时保留原依赖及版本，空数组表示移除全部。' }

export const lightAppTools = [
  {
    name: 'light_app_list', description: '列出当前工作空间的轻应用草稿。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'light_app_get_draft', description: '读取应用草稿、模块开发规范、离线组件及模板、已登记的 operations 和所属空间可用的 capabilities。将 files 写入返回的 workspacePath 后开发。',
    inputSchema: { type: 'object', properties: { appId: { type: 'string' } }, required: ['appId'] },
  },
  {
    name: 'light_app_save_draft', description: '将空间中开发的 HTML、CSS 和 JS 同步为轻应用草稿。使用最近读取的 revision。使用离线组件时提交 libraries 名称列表。需要调用能力时，一起传入完整 operations，将代码中的 guanyin.call 操作名绑定到所属空间已发布的接口、工具或模型；省略 operations 保留原配置。由管理员确认授权后发布。',
    inputSchema: {
      type: 'object', required: ['appId', 'revision', 'files'],
      properties: {
        appId: { type: 'string' }, revision: { type: 'integer' }, libraries: librarySchema,
        operations: { type: 'object', maxProperties: 10, additionalProperties: { type: 'object',
          required: ['kind', 'instanceId'], properties: {
            kind: { enum: ['mcp', 'model', 'skills', 'api'] }, instanceId: { type: 'string' },
            releaseId: { type: 'string' }, serverId: { type: 'string' }, tool: { type: 'string' },
            providerId: { type: 'string' }, model: { type: 'string' }, instruction: { type: 'string' },
          } } },
        files: { type: 'object', required: ['index.html'], additionalProperties: false, properties: {
          'index.html': { type: 'string' }, 'style.css': { type: 'string' }, 'app.js': { type: 'string' },
        } },
      },
    },
  },
  ...guideTools,
]

export async function lightAppSpaceTool(apps, instance, name, input, { platform, catalog, probe } = {}) {
  if (name === 'light_app_list') return { apps: await apps.forSpace(instance.id) }
  const app = validId(input.appId) && await apps.get(input.appId)
  if (!app || app.instance_id !== instance.id) fail(404, '当前空间没有该应用')
  if (guideTools.some(tool => tool.name === name)) return readGuide(name, input)
  if (name === 'light_app_get_draft') {
    const libraries = libraryDetails(app.libraries)
    return {
      guide: developmentGuide, availableLibraries: libraryCatalog, templates: Object.keys(templates),
      libraries: libraries.map(lib => lib.name),
      libraryVersions: Object.fromEntries(libraries.map(lib => [lib.name, lib.version])),
      name: app.name, revision: app.revision, files: app.draft,
      workspacePath: `/workspace/guanyin-apps/${app.id}`,
      operations: app.draft_operations ?? app.operations,
      capabilities: catalog ? await catalog(instance.id) : [],
    }
  }
  if (name !== 'light_app_save_draft') fail(400, '不支持的轻应用工具')
  const libraries = selectLibraries(input.libraries, app.libraries)
  const revision = validRevision(input.revision)
  if (revision !== app.revision) conflict()
  const files = lightAppFiles(input.files)
  const operations = input.operations === undefined
    ? undefined : await normalizeOperations(platform, app, input.operations, probe)
  const saved = await apps.saveDraft(app.id, revision, files, operations, libraries)
  if (!saved) conflict()
  return saved
}

// Leave legacy responses unchanged, including their three-file payload.
function runtimeLibraries(row) {
  return row.libraries?.length ? { libraries: libraryDetails(row.libraries) } : {}
}

export function lightAppsHttp({ apps, platform, bodyJson, sendJson, targets, invoke, startDevelopment }) {
  const running = new Map()
  const limit = new Map()

  async function roles(user, app) {
    const admin = user?.role === 'platform_admin'
    const sameTenant = user?.tenantId === app.tenant_id
    if (!user || (!admin && !sameTenant)) return { audience: false, manage: false }
    const member = await platform.instanceOwnedByUser(app.instance_id, user.id)
    const configure = admin || user.appAdmin === true
    const develop = admin || Boolean(member)
    return {
      admin, configure, develop, manage: configure || develop,
      audience: sameTenant && app.audience.includes(user.id), impersonation: admin && !member,
      publish: configure || ['owner', 'operator'].includes(member?.accessRole),
      remove: admin || member?.accessRole === 'owner',
    }
  }

  async function configuration(app, value) {
    const accessMode = value.accessMode ?? app.access_mode
    if (!['login','link'].includes(accessMode)) fail(400, '访问方式无效')
    if (!object(value.operations) || Object.keys(value.operations).length > 10 ||
        (accessMode === 'login' && (!Array.isArray(value.audience) || value.audience.length > 100 || !value.audience.every(validId)))) {
      fail(400, '最多设置 10 个操作和 100 位访问人员')
    }
    const audience = accessMode === 'link' ? app.audience : [...new Set(value.audience)]
    if (accessMode === 'login') {
      const users = await Promise.all(audience.map(id => platform.userById(id)))
      if (users.some(user => !user?.enabled || user.tenantId !== app.tenant_id)) fail(400, '访问人员须为同租户的启用账号')
    }
    const operations = await normalizeOperations(platform, app, value.operations)
    if (accessMode === 'link') for (const target of Object.values(operations)) {
      if (target.kind === 'api' && (await platform.appApiInvocation(app.instance_id,target.releaseId))?.contract?.executor !== 'workspace-skills') {
        fail(403, '免登录应用只允许绑定平台的只读接口')
      }
    }
    if (accessMode === 'link' && value.approveLinkAccess !== true) fail(400, '请确认可向持有链接的访客开放页面及所配置的接口结果')
    if (accessMode === 'login' && Object.keys(operations).length && value.approveDataScope !== true) fail(400, '请确认所有授权用户均可访问这些接口所返回的数据')
    return { operations, audience, accessMode }
  }

  function sameTarget(left, right) {
    return left && right && Object.keys(left).length === Object.keys(right).length &&
      Object.entries(left).every(([key, value]) => right[key] === value)
  }

  function rateLimit(app, user, linkAccess) {
    const now = Date.now()
    for (const [id, value] of limit) if (value.until <= now) limit.delete(id)
    const key = `${app.id}:${linkAccess ? 'link' : user.id}`
    const value = limit.get(key) || { count: 0, until: now + 60_000 }
    if (value.count >= 30 || limit.size >= 10000 && !limit.has(key) ||
        (running.get(app.id) || 0) >= 4) fail(429, '请求过多，请稍后重试')
    value.count++
    limit.set(key, value)
    running.set(app.id, (running.get(app.id) || 0) + 1)
    return () => {
      const remaining = running.get(app.id) - 1
      if (remaining) running.set(app.id, remaining)
      else running.delete(app.id)
    }
  }

  async function call(req, res, app, user, access) {
    const { operation, input, version, preview, taskOnly } = await bodyJson(req)
    if (typeof operation !== 'string' || !operationName.test(operation) ||
        !object(input) || Buffer.byteLength(JSON.stringify(input)) > 16 * 1024) fail(400, '操作或输入格式无效')
    let target
    let linkAccess = false
    if (preview === true) {
      if (!user) fail(401, '请先登录')
      if (!access.manage) fail(403, '没有草稿预览权限')
      if (app.access_mode !== 'link' && !access.audience) fail(403, '当前账号未获能力调用授权')
      if (version !== app.revision) fail(409, '草稿配置已更新，请刷新页面')
      target = Object.hasOwn(app.operations, operation) && app.operations[operation]
    } else {
      if (!app.online) fail(404, '应用已下线')
      const release = await apps.release(app.id, app.active_version)
      linkAccess = isLinkAccess(app, release)
      if (!linkAccess && !user) fail(401, '请先登录')
      if (!linkAccess && !access.audience) fail(403, '当前账号未获能力调用授权')
      if (version !== app.active_version) fail(409, '线上版本已更新，请刷新页面')
      target = release && Object.hasOwn(release.operations, operation) && release.operations[operation]
      if (!target || !Object.hasOwn(app.operations, operation) || !sameTarget(target, app.operations[operation])) {
        fail(403, '此操作未授权或已撤权')
      }
    }
    if (!target) fail(403, '此操作未授权')
    if (taskOnly === true && target.kind !== 'api') fail(400, '该操作不支持后台任务')
    const done = rateLimit(app, user, linkAccess)
    try {
      const { instruction, ...auditTarget } = target
      const id = await apps.startCall({ app: preview ? { ...app, active_version: 0 } : app, user, operation, target: auditTarget })
      if (!id) fail(404, '应用不存在')
      let result
      try {
        const source = await checkTarget(platform, app, target)
        result = await invoke(target, source, input, { callId: id, appId: app.id, appName: app.name, publicLink: app.access_mode === 'link' })
      } catch (error) {
        await apps.finishCall(id, 'failed')
        fail([400, 403, 409, 429, 504].includes(error.status) ? error.status : 502,
          error.status ? error.message : '服务暂不可用，请稍后重试')
      }
      if (target.kind === 'api') return sendJson(res, 202, { run: result })
      await apps.finishCall(id, 'succeeded')
      return sendJson(res, 200, { result })
    } finally { done() }
  }

  async function runStatus(req, res, app, user, access) {
    const { runId, token } = await bodyJson(req)
    if (!validId(runId) || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) fail(400, '任务凭证无效')
    const record = await apps.apiRun(app.id, runId, token)
    if (!record || (record.actorId && record.actorId !== user?.id)) fail(404, '任务不存在或未授权')
    if (record.version === 0) {
      if (!access.manage || (app.access_mode !== 'link' && !access.audience)) fail(404, '任务不存在或未授权')
    } else {
      const release = app.online && await apps.release(app.id, app.active_version)
      if (!release || (!access.audience && !isLinkAccess(app, release)) ||
          !Object.hasOwn(release.operations, record.operation) ||
          !sameTarget(release.operations[record.operation], record.target)) fail(404, '任务不存在或未授权')
    }
    const target = Object.hasOwn(app.operations, record.operation) && app.operations[record.operation]
    if (!sameTarget(target, record.target)) fail(404, '任务不存在或未授权')
    await checkTarget(platform, app, target)
    const run = { runId, status: record.status }
    if (record.status === 'succeeded') run.output = record.output
    if (record.status === 'failed') run.error = '任务执行失败，可在接口运行记录中查看详情'
    if (record.status === 'timed_out') run.error = '任务执行超时'
    if (record.status === 'cancelled') run.error = '任务已取消'
    return sendJson(res, 200, { run })
  }

  function isLinkAccess(app, release) {
    return app.access_mode === 'link' && release?.access_mode === 'link'
  }

  return async (req, res, path, user) => {
    try {
      const match = /^\/api\/light-apps(?:\/([^/]+)(?:\/([^/]+))?)?$/.exec(path)
      if (!match) fail(404, '接口不存在')
      const [, appId, action] = match
      const method = req.method
      const published = appId && (action === 'content' && method === 'GET' || ['invoke', 'run-status'].includes(action) && method === 'POST')
      if (!published && !user) fail(401, '请先登录')
      if (method !== 'GET') {
        const origin = URL.parse(req.headers.origin || '')
        if (req.headers['x-guanyin-app-request'] !== '1' || !origin ||
            !['http:', 'https:'].includes(origin.protocol) || origin.host !== req.headers.host ||
            ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) fail(403, '请求来源无效')
      }
      if (!appId && method === 'GET') {
        const params = new URL(req.url || '', 'http://localhost').searchParams
        const paginated = params.has('page')
        const includeSpaces = !paginated || params.get('includeSpaces') === '1'
        const pageNumber = (value, fallback, max) => Math.min(max, Math.max(1, Number.parseInt(value, 10) || fallback))
        const status = params.get('status')
        const instanceId = params.get('instanceId') || null
        if (paginated && instanceId && !validId(instanceId)) fail(400, '空间编号无效')
        const options = paginated ? {
          page: pageNumber(params.get('page'), 1, 2147483647),
          pageSize: pageNumber(params.get('pageSize'), 12, 50),
          query: (params.get('q') || '').trim().slice(0, 160),
          status: ['draft', 'live'].includes(status) ? status : 'all',
          instanceId, includeSpaces,
        } : undefined
        const [listing, own] = await Promise.all([
          apps.list(user, options),
          includeSpaces ? platform.listInstances(user) : null,
        ])
        if (!includeSpaces) return sendJson(res, 200, listing)
        const access = new Set(own.map(space => space.id))
        const spaces = user.role === 'platform_admin'
          ? await platform.listAllInstances() : own.filter(space => space.tenantId === user.tenantId)
        return sendJson(res, 200, {
          ...(paginated ? listing : { apps: listing }),
          spaces: spaces.filter(s => s.status !== 'deleting').map(({ id, name }) => ({ id, name, impersonation: !access.has(id) })),
        })
      }
      if (!appId && method === 'POST') {
        const { instanceId, name } = await bodyJson(req)
        if (!validId(instanceId) || typeof name !== 'string' || !name.trim() || name.trim().length > 80) fail(400, '请选择空间并填写应用名称')
        const member = user.role === 'platform_admin'
          ? await platform.instanceById(instanceId) : await platform.instanceOwnedByUser(instanceId, user.id)
        if (!member || (user.role !== 'platform_admin' && member.tenantId !== user.tenantId)) fail(403, '没有空间开发权限')
        const row = await apps.create(instanceId, name.trim(), starter)
        if (!row) fail(409, '空间不可用或应用数量已达 20 个')
        return sendJson(res, 201, row)
      }
      const app = validId(appId) && await apps.get(appId)
      if (!app) fail(404, '应用不存在')
      const access = await roles(user, app)
      if (action === 'content' && method === 'GET') {
        if (!app.online) {
          if (!user && app.access_mode !== 'link') fail(401, '请先登录')
          fail(404, '应用尚未上线')
        }
        const release = await apps.release(app.id, app.active_version)
        if (!isLinkAccess(app, release)) {
          if (!user) fail(401, '请先登录')
          if (!access.audience && !access.manage) fail(404, '应用不存在或未授权')
        }
        if (!release) fail(404, '发布版本不存在')
        return sendJson(res, 200, { name: app.name, files: release.files, version: app.active_version, ...runtimeLibraries(release) })
      }
      if (action === 'invoke' && method === 'POST') return await call(req, res, app, user, access)
      if (action === 'run-status' && method === 'POST') return await runStatus(req, res, app, user, access)
      if (!access.manage) fail(404, '应用不存在或未授权')
      // Reviewing an application never grants access to its workspace or permission to edit files.
      if (!access.develop && (action === 'development' || (action === 'draft' && method === 'PUT'))) {
        fail(403, '没有空间开发权限')
      }
      if (action === 'development' && method === 'GET') {
        const development = await apps.development(app.id, user.id)
        return sendJson(res, 200, { sessionId: development?.sessionId || null, ready: development?.seeded === true })
      }
      if (action === 'development' && method === 'POST') {
        const { requirement = '' } = await bodyJson(req)
        if (typeof requirement !== 'string' || requirement.length > 6000) fail(400, '开发需求最多 6000 字')
        const result = await startDevelopment({ req, user, app, requirement: requirement.trim() })
        if (result?.starting) return sendJson(res, 202, result)
        if (!result?.sessionId) fail(400, '请先填写应用开发需求或刷新应用状态')
        return sendJson(res, 200, result)
      }
      if (action === 'draft' && method === 'GET') {
        return sendJson(res, 200, { name: app.name, files: app.draft, version: app.revision, ...runtimeLibraries(app) })
      }
      if (!action && method === 'GET') {
        return sendJson(res, 200, {
          id: app.id, name: app.name, instanceId: app.instance_id, spaceName: app.space_name,
          revision: app.revision, online: app.online, version: app.active_version,
          accessMode: app.access_mode, ...runtimeLibraries(app),
          canPublish: access.publish, canDelete: access.remove, canConfigure: access.configure, canEnter: access.develop, impersonation: access.impersonation,
          pendingCapabilities: app.draft_operations !== null,
          operations: access.configure ? app.draft_operations ?? app.operations : Object.keys(app.draft_operations ?? app.operations),
          ...(access.configure && { audience: app.audience, ...await targets(app.instance_id, app.tenant_id) }),
          releases: await apps.releases(app.id), calls: access.publish ? await apps.calls(app.id) : [],
        })
      }
      if (!action && method === 'DELETE' && access.remove) {
        const { revision } = await bodyJson(req)
        if (!await apps.remove(app.id, validRevision(revision), user.id, access.admin)) conflict()
        return sendJson(res, 200, { ok: true })
      }
      if (action === 'draft' && method === 'PUT') {
        const { files, revision, libraries } = await bodyJson(req)
        const result = await apps.saveDraft(app.id, validRevision(revision), lightAppFiles(files), undefined,
          selectLibraries(libraries, app.libraries))
        if (!result) conflict()
        return sendJson(res, 200, result)
      }
      if (action === 'config' && method === 'PUT' && access.configure) {
        const value = await bodyJson(req)
        const { operations, audience, accessMode } = await configuration(app, value)
        const result = await apps.configure(app.id, operations, audience, validRevision(value.revision), accessMode)
        if (!result) conflict()
        return sendJson(res, 200, result)
      }
      if (method === 'POST' && access.publish) {
        if (action === 'publish') {
          const { revision } = await bodyJson(req)
          const version = await apps.publish(app.id, validRevision(revision), user.id)
          if (!version) conflict()
          return sendJson(res, 200, { version })
        }
        if (action === 'activate') {
          const { version } = await bodyJson(req)
          if (!await apps.activate(app.id, validRevision(version))) fail(404, '发布版本不存在')
          return sendJson(res, 200, { version })
        }
        if (action === 'offline') {
          if (!await apps.offline(app.id)) fail(404, '应用不存在')
          return sendJson(res, 200, { ok: true })
        }
      }
      fail(403, '当前账号无权执行此操作')
    } catch (error) {
      if (error instanceof SyntaxError) return sendJson(res, 400, { error: '请求格式无效' })
      if (error.message === 'request_too_large') return sendJson(res, 413, { error: '请求过大' })
      if (error.status === 429) return sendJson(res, 429, { error: error.message }, { 'retry-after': '5' })
      if (error.status) return sendJson(res, error.status, { error: error.message })
      throw error
    }
  }
}
