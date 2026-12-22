import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { LightAppStore } from '../light-app-store.mjs'
import { lightAppsHttp, lightAppSpaceTool } from '../light-apps.mjs'
import { callLightAppMcp, lightAppSkillCatalog } from '../light-app-capabilities.mjs'

test('light app snapshots, non-member access, link access, workspace boundaries and immediate revocation', {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const schema = 'light_' + randomUUID().replaceAll('-', '')
  const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c search_path=${schema}` })
  const tenantId = randomUUID()
  const owner = { id: randomUUID(), tenantId, role: 'member', enabled: true }
  const reader = { id: randomUUID(), tenantId, role: 'member', enabled: true }
  const outsider = { id: randomUUID(), tenantId, role: 'member', enabled: true }
  const developer = { id: randomUUID(), tenantId, role: 'member', enabled: true }
  const operator = { id: randomUUID(), tenantId, role: 'member', enabled: true }
  const admin = { id: randomUUID(), tenantId, role: 'platform_admin', enabled: true }
  const space = { id: randomUUID(), name: '开发空间', tenantId, version: '0.2.1-test', status: 'stopped' }
  const source = { id: randomUUID(), name: '材料数据', tenantId, status: 'running' }
  const serverId = randomUUID()
  const tools = ['read']
  const calls = []
  const members = new Map([[owner.id, 'owner'], [operator.id, 'operator'], [developer.id, 'member']])
  const platform = {
    listAllInstances: async () => [space, source],
    listInstances: async user => user.id === owner.id ? [space] : [],
    instanceById: async id => [space, source].find(instance => instance.id === id),
    instanceOwnedByUser: async (id, user) => id === space.id && members.has(user) &&
      { ...space, accessRole: members.get(user) },
    userById: async id => [owner, reader, outsider, admin].find(user => user.id === id),
    listSpaceMcpBindings: async () => [{ id: serverId, enabled: true, allowedTools: tools }],
  }
  try {
    await db.query(`CREATE SCHEMA ${schema}`)
    await db.query(`
      CREATE TABLE instances(id uuid PRIMARY KEY,name text,tenant_id uuid,status text,deleted_at timestamptz);
      CREATE TABLE api_runs(id uuid PRIMARY KEY,status text,output jsonb);
      CREATE TABLE users(id uuid PRIMARY KEY,username text,display_name text);
      CREATE TABLE instance_members(instance_id uuid,user_id uuid,access_role text);`)
    for (const instance of [space,source]) {
      await db.query('INSERT INTO instances(id,name,tenant_id,status) VALUES($1,$2,$3,$4)',
        [instance.id, instance.name, instance.tenantId, instance.status])
    }
    for (const user of [owner,reader,outsider,developer,operator,admin]) {
      await db.query('INSERT INTO users VALUES($1,$2,$2)', [user.id,user.id])
    }
    for (const [userId, role] of members) {
      await db.query('INSERT INTO instance_members VALUES($1,$2,$3)', [space.id,userId,role])
    }
    const apps = new LightAppStore(db)
    await apps.init()
    const http = lightAppsHttp({
      apps, platform, bodyJson: async req => req.body,
      sendJson: (_, status, data) => ({ status, ...data }),
      targets: async () => ({}),
      startDevelopment: async ({ requirement }) => requirement === '预热会话' ? { starting: true } : null,
      invoke: async (_, from, input) => { calls.push(from.id); return [input.product] },
    })
    const headers = { 'x-guanyin-app-request': '1', origin: 'https://portal.example', host: 'portal.example' }
    const request = (user, method, path, body, override = headers) => {
      const url = '/api/light-apps' + path
      return http({ method, body, url, headers: override }, {}, url.split('?')[0], user)
    }
    const created = await request(owner,'POST','',{ instanceId: space.id, name: '材料清单查询' })
    assert.equal(created.status, 201)
    const path = '/' + created.id
    assert.deepEqual(await request(owner, 'POST', path + '/development', { requirement: '预热会话' }),
      { status: 202, starting: true })
    assert.equal((await request(outsider, 'POST', path + '/development', { requirement: '预热会话' })).status, 404)
    let sessionId
    await assert.rejects(apps.develop(created.id,owner.id,'添加材料筛选',async (state, markCreated) => {
      sessionId = state.sessionId
      await markCreated()
      throw new Error('prompt transport interrupted')
    }), /interrupted/)
    assert.deepEqual(await apps.development(created.id,owner.id),{ sessionId, seeded:false })
    assert.equal(await apps.develop(created.id,owner.id,'ignored if already reserved',async state => {
      assert.equal(state.sessionId,sessionId)
      assert.equal(state.requirement,'添加材料筛选')
      assert.equal(state.created,true)
    }),sessionId)
    assert.equal(await apps.develop(created.id,owner.id,'',async () => assert.fail('already seeded')),sessionId)
    assert.equal(await apps.development(created.id,reader.id),undefined)
    const configure = {
      revision: 1, audience: [reader.id], approveDataScope: true,
      operations: {
        materials: { kind: 'mcp', instanceId: space.id, serverId, tool: 'read' },
      },
    }
    assert.equal((await request(owner,'PUT',path + '/config',configure)).status,403)
    const otherSpace = { ...configure, operations: { materials: { ...configure.operations.materials, instanceId: source.id } } }
    assert.equal((await request(admin,'PUT',path + '/config',otherSpace)).status,403)
    assert.equal((await request(admin,'PUT',path + '/config',configure)).status,200)
    const saved = await lightAppSpaceTool(apps, space, 'light_app_save_draft', {
      appId: created.id, revision: 2, files: { 'index.html': '<h1>首版</h1>' },
    })
    await assert.rejects(lightAppSpaceTool(apps, source, 'light_app_get_draft', { appId: created.id }), /当前空间/)
    assert.equal((await request(owner,'POST',path + '/publish',{ revision:saved.revision })).version,1)
    const draftOnly = await apps.create(space.id, '故障告警', { 'index.html': '<h1>稿件</h1>' })
    const otherDraft = await apps.create(source.id, '另一个应用', { 'index.html': '<h1>稿件</h1>' })
    const listPage = (user, values) => request(user, 'GET', '?' + new URLSearchParams({ page: 1, pageSize: 1, ...values }))
    const first = await listPage(owner, { q: '开发空间', includeSpaces: 1 })
    const second = await listPage(owner, { q: '开发空间', page: 2 })
    assert.equal(first.status, 200)
    assert.equal(first.total, 2)
    assert.deepEqual(first.apps.map(app => app.id), [draftOnly.id])
    assert.deepEqual(second.apps.map(app => app.id), [created.id])
    const clamped = await listPage(owner, { q: '开发空间', page: 30 })
    assert.equal(clamped.page, 2)
    assert.deepEqual(clamped.apps, second.apps)
    assert.deepEqual(first.filterSpaces, [{ id: space.id, name: space.name }])
    const readerPage = await listPage(reader, { q: '开发空间', includeSpaces: 1 })
    assert.deepEqual(readerPage.apps.map(app => app.id), [created.id])
    assert.deepEqual(readerPage.spaces, [])
    assert.deepEqual(readerPage.filterSpaces, first.filterSpaces)
    assert.deepEqual((await listPage(outsider, { q: '开发空间', includeSpaces: 1 })).filterSpaces, [])
    assert.equal((await listPage(admin, { q: '材料数据', instanceId: source.id, status: 'draft' })).apps[0].id, otherDraft.id)
    assert.equal((await listPage(admin, { q: '材料数据', instanceId: space.id })).total, 0)
    assert.equal((await listPage(owner, { q: '材料清单', status: 'live' })).total, 1)
    assert.equal((await listPage(owner, { q: '%' })).total, 0)
    assert.equal((await request(reader,'GET','')).apps[0].canDevelop,false)
    assert.equal((await request(reader,'GET',path + '/content')).files['index.html'],'<h1>首版</h1>')
    assert.equal((await request(reader,'GET',path + '/draft')).status,404)
    assert.equal((await request(outsider,'GET',path + '/content')).status,404)
    const invocation = { operation: 'materials', input: { product: 'A' }, version: 1 }
    assert.equal((await request(outsider,'POST',path + '/invoke',invocation)).status,403)
    assert.equal((await request(reader,'POST',path + '/invoke',invocation,{...headers, origin:'null'})).status,403)
    assert.deepEqual((await request(reader,'POST',path + '/invoke',invocation)).result,['A'])
    assert.deepEqual(calls,[space.id])
    assert.equal((await apps.calls(created.id))[0].actor,reader.id)
    const updated = await request(owner,'PUT',path + '/draft',{ revision: 4, files: { 'index.html':'<h1>第二版</h1>' } })
    assert.equal((await request(reader,'GET',path + '/content')).files['index.html'],'<h1>首版</h1>')
    assert.equal((await request(owner,'POST',path + '/publish',{ revision: updated.revision })).version,2)
    assert.equal((await request(reader,'POST',path + '/invoke',invocation)).status,409)
    assert.equal((await request(owner,'POST',path + '/activate',{ version:1 })).status,200)
    assert.equal((await request(reader,'GET',path + '/content')).version,1)
    tools.length = 0
    assert.equal((await request(reader,'POST',path + '/invoke',invocation)).status,403)
    assert.deepEqual(calls,[space.id])
    assert.equal((await request(null,'GET',path + '/content')).status,401)
    assert.equal((await request(null,'POST',path + '/invoke',invocation)).status,401)
    assert.equal((await request(null,'GET',path + '/draft')).status,401)
    tools.push('read')
    const link = { ...configure, revision:6, accessMode:'link', approveLinkAccess:true }
    assert.equal((await request(admin,'PUT',path + '/config',{...link,approveLinkAccess:false})).status,400)
    assert.equal((await request(admin,'PUT',path + '/config',link)).status,200)
    assert.equal((await request(null,'GET',path + '/content')).status,401, 'private release stays private')
    assert.equal((await request(reader,'GET',path + '/content')).status,200, 'existing audience retains access during publication')
    assert.equal((await request(owner,'POST',path + '/publish',{ revision:7 })).version,3)
    assert.equal((await request(null,'GET',path + '/content')).version,3)
    assert.equal((await request(null,'POST',path + '/invoke',{...invocation,version:3,preview:true})).status,401)
    assert.deepEqual((await request(null,'POST',path + '/invoke',{...invocation,version:3})).result,['A'])
    assert.equal((await apps.calls(created.id))[0].actor,'匿名访问')
    assert.equal((await request(owner,'POST',path + '/activate',{version:1})).status,200)
    assert.equal((await request(null,'GET',path + '/content')).status,401,'rollback to a private release stays private')
    assert.equal((await request(owner,'POST',path + '/activate',{version:3})).status,200)
    assert.equal((await request(admin,'PUT',path + '/config',{...configure,revision:8,accessMode:'login',operations:{},audience:[]})).status,200)
    assert.equal((await request(null,'GET',path + '/content')).status,401,'revocation is immediate')
    assert.equal((await request(reader,'GET',path + '/content')).status,404)
    assert.equal((await request(owner,'POST',path + '/offline')).status,200)
    assert.equal((await request(owner,'GET',path + '/content')).status,404)
    const auto = await request(owner,'POST','',{ instanceId: space.id, name: '空间登记应用' })
    const autoPath = '/' + auto.id
    const draft = { appId: auto.id, revision: 1, files: { 'index.html':'<main>测试应用</main>' } }
    const toolContext = {
      platform, catalog: async id => [{ id }], probe: async target => {
        assert.equal(target.kind, 'mcp')
        assert.equal(target.tool, 'read')
      },
    }
    await assert.rejects(lightAppSpaceTool(apps, space, 'light_app_save_draft',
      {...draft, operations:otherSpace.operations}, toolContext), /所属空间/)
    assert.deepEqual((await lightAppSpaceTool(apps, space, 'light_app_get_draft', {appId:auto.id}, toolContext)).capabilities, [{id:space.id}])
    const added = await lightAppSpaceTool(apps, space, 'light_app_save_draft',
      {...draft,operations:configure.operations}, toolContext)
    assert.equal(added.pendingCapabilities,true)
    assert.deepEqual((await apps.get(auto.id)).operations,{})
    assert.equal((await request(owner,'POST',autoPath+'/publish',{revision:2})).status,409)
    await t.test('tenant app administrators can review and publish without gaining workspace or data access', async () => {
      const manager = { ...outsider, appAdmin: true }
      const foreign = { ...manager, tenantId: randomUUID() }
      const transferredOwner = { ...owner, appAdmin: true, tenantId: foreign.tenantId }
      const otherManager = { ...outsider, mcpAdmin: true, apiAdmin: true, knowledgeAdmin: true }
      for (const unauthorized of [foreign, transferredOwner, otherManager]) {
        const page = await listPage(unauthorized, { includeSpaces: 1 })
        assert.equal(page.total, 0)
        assert.deepEqual(page.filterSpaces, [])
        assert.deepEqual(page.spaces, [])
        assert.equal((await request(unauthorized, 'POST', '', { name: '新应用', instanceId: space.id })).status, 403)
        assert.equal((await request(unauthorized, 'GET', autoPath)).status, 404)
        assert.equal((await request(unauthorized, 'PUT', autoPath + '/config', configure)).status, 404)
        assert.equal((await request(unauthorized, 'POST', autoPath + '/publish', { revision: 2 })).status, 404)
      }
      const globalAdmin = { ...admin, tenantId: foreign.tenantId }
      assert.equal((await request(globalAdmin, 'GET', autoPath)).canConfigure, true)
      assert.equal((await listPage(globalAdmin, { q: '空间登记应用' })).apps[0].canPublish, true)
      const page = await listPage(manager, { q: '空间登记应用', status: 'draft', includeSpaces: 1 })
      assert.equal(page.apps[0].id, auto.id)
      assert.equal(page.apps[0].canPublish, true)
      assert.equal(page.apps[0].canDevelop, false)
      assert.deepEqual(page.spaces, [])
      assert.equal(page.filterSpaces.length, 2)
      assert.ok((await request(manager, 'GET', '')).apps.some(row => row.id === auto.id))

      const detail = await request(manager, 'GET', autoPath)
      assert.equal(detail.canConfigure, true)
      assert.equal(detail.canPublish, true)
      assert.equal(detail.canEnter, false)
      assert.equal(detail.impersonation, false)
      assert.equal(detail.canDelete, false)
      assert.equal(detail.pendingCapabilities, true)
      assert.deepEqual(detail.operations, configure.operations)
      assert.equal((await request(manager, 'GET', autoPath + '/draft')).status, 200)
      assert.equal((await request(manager, 'POST', '', { name: '新应用', instanceId: space.id })).status, 403)
      assert.equal((await request(manager, 'GET', autoPath + '/development')).status, 403)
      assert.equal((await request(manager, 'POST', autoPath + '/development', {})).status, 403)
      assert.equal((await request(manager, 'PUT', autoPath + '/draft', draft)).status, 403)
      assert.equal((await request(manager, 'DELETE', autoPath, { revision: 2 })).status, 403)
      assert.equal((await request(manager, 'POST', autoPath + '/publish', { revision: 2 })).status, 409)
      assert.equal((await request(manager, 'PUT', autoPath + '/config', { ...otherSpace, revision: 2 })).status, 403)
      assert.equal((await request(manager, 'PUT', autoPath + '/config', { ...configure, revision: 2 })).status, 200)
      assert.equal((await request(manager, 'POST', autoPath + '/publish', { revision: 3 })).version, 1)
      assert.equal((await request(manager, 'POST', autoPath + '/invoke', invocation)).status, 403)
      assert.equal((await request(manager, 'POST', autoPath + '/invoke', { ...invocation, preview: true, version: 4 })).status, 403)
      assert.equal((await request(manager, 'POST', autoPath + '/offline')).status, 200)
      assert.equal((await request(manager, 'POST', autoPath + '/activate', { version: 1 })).status, 200)
      assert.equal((await request(outsider, 'POST', autoPath + '/offline')).status, 404)
    })
    assert.deepEqual((await request(reader,'POST',autoPath+'/invoke',invocation)).result,['A'])
    const skillOperations = { 'skill-catalog': { kind:'skills',instanceId:space.id } }
    assert.equal(await apps.skillCatalogSession(created.id),sessionId)
    assert.equal((await request(admin,'PUT',autoPath+'/config',{...configure,revision:4,operations:skillOperations})).status,200)
    const result = lightAppSkillCatalog({skills:[{name:'示例',path:'/internal/path',description:'内部说明'}]},{publicLink:true})
    assert.equal(result.total,1)
    assert.deepEqual(result.skills,[{name:'示例'}])
    assert.deepEqual(lightAppSkillCatalog({skills:[{name:'示例',path:'/internal/path',description:'内部说明'}]},
      {publicLink:false}).skills,[{name:'示例',description:'内部说明'}])

    // A lost session is replaced under the existing lock, using the original requirement.
    const replaced = await apps.develop(created.id, owner.id, '', async (state, markCreated) => {
      assert.notEqual(state.sessionId, sessionId)
      assert.equal(state.created, false)
      assert.equal(state.requirement, '添加材料筛选')
      await markCreated()
    }, async id => { assert.equal(id, sessionId); return false })
    assert.deepEqual(await apps.development(created.id, owner.id), {sessionId: replaced, seeded: true})

    await t.test('optional libraries are isolated per draft and per release, including legacy saves', async () => {
      const files = { 'index.html': '<main>原应用</main>', 'app.js': 'const echarts = 1' }
      const { id: appId } = await apps.create(space.id, '旧应用', files)
      const path = '/' + appId
      const tool = (name, args = {}) => lightAppSpaceTool(apps, space, 'light_app_' + name, { appId, ...args })
      const draft = () => request(developer, 'GET', path + '/draft')
      const live = () => request(owner, 'GET', path + '/content')
      assert.equal((await request(owner, 'POST', path + '/publish', { revision: 1 })).version, 1)
      const legacy = await live()
      assert.deepEqual(legacy.files, files)
      assert.equal('libraries' in legacy, false)
      assert.equal('libraries' in await draft(), false)
      const original = await tool('get_draft')
      assert.deepEqual(original.libraries, [])
      assert.match(original.guide, /保留/)
      assert.ok(original.templates.includes('dashboard'))
      assert.ok(original.availableLibraries.some(x => x.name === 'echarts'))
      await assert.rejects(lightAppSpaceTool(apps, source, 'light_app_get_example', { appId, library: 'g6' }), /当前空间/)
      const example = await tool('get_template', { template: 'dashboard' })
      assert.deepEqual(await tool('get_draft'), original)
      await assert.rejects(tool('save_draft', { revision: 2, files, libraries: ['unknown'] }), /内置组件/)
      assert.equal((await request(developer, 'PUT', path + '/draft', { revision: 2, files, libraries: null })).status, 400)
      assert.equal((await tool('save_draft', { revision: 2, ...example })).revision, 3)
      const pinned = (await draft()).libraries
      assert.deepEqual(pinned.map(x => x.name), ['echarts'])
      assert.deepEqual((await tool('get_draft')).libraryVersions, { echarts: pinned[0].version })
      assert.deepEqual(await live(), legacy)
      assert.equal((await request(developer, 'PUT', path + '/draft', { revision: 3, files: example.files })).revision, 4)
      assert.deepEqual((await draft()).libraries, pinned)
      assert.equal((await tool('save_draft', { revision: 4, files: example.files })).revision, 5)
      assert.deepEqual((await draft()).libraries, pinned)
      assert.equal((await request(operator, 'POST', path + '/publish', { revision: 5 })).version, 2)
      assert.deepEqual((await live()).libraries, pinned)
      await assert.rejects(tool('save_draft', { revision: 5, files, libraries: [] }), /刷新/)
      await tool('save_draft', { revision: 6, files, libraries: [] })
      assert.equal('libraries' in await draft(), false)
      assert.deepEqual((await live()).libraries, pinned)
      assert.equal((await request(owner, 'POST', path + '/activate', { version: 1 })).status, 200)
      assert.deepEqual(await live(), legacy)
    })

    const personal = await request(developer, 'POST', '', { instanceId: space.id, name: '成员创建的草稿' })
    assert.equal(personal.status, 201)
    const personalPath = '/' + personal.id
    const creator = await request(developer, 'GET', personalPath)
    assert.equal(creator.canDelete, false)
    assert.equal(creator.canPublish, false)
    assert.equal(creator.canConfigure, false)
    assert.equal(creator.canEnter, true)
    const preview = await request(developer, 'GET', personalPath + '/draft')
    assert.equal(preview.status, 200)
    assert.ok(preview.files['index.html'])
    assert.equal((await request(developer, 'POST', personalPath + '/publish', { revision: 1 })).status, 403)
    assert.equal((await request(developer, 'DELETE', personalPath, { revision: 1 })).status, 403)
    assert.equal((await request(developer, 'DELETE', '/' + draftOnly.id, { revision: 1 })).status, 403)
    const operatorView = await request(operator, 'GET', personalPath)
    assert.equal(operatorView.canPublish, true)
    assert.equal(operatorView.canDelete, false)
    assert.equal((await request(operator, 'DELETE', personalPath, { revision: 1 })).status, 403)
    assert.equal(await apps.remove(personal.id, 1, operator.id, false), false)
    assert.equal((await request(admin, 'GET', personalPath)).canDelete, true)
    assert.equal((await request(admin, 'DELETE', personalPath, { revision: 2 })).status, 409)
    assert.equal((await request(admin, 'DELETE', personalPath, { revision: 1 })).status, 200)
    assert.equal((await request(developer, 'GET', personalPath)).status, 404)
    assert.ok(!(await apps.forSpace(space.id)).some(app => app.id === personal.id))

    const active = await request(owner, 'GET', autoPath)
    assert.equal(active.online, true)
    assert.equal(active.canDelete, true)
    assert.equal((await request(operator, 'DELETE', autoPath, { revision: active.revision })).status, 403)
    assert.equal((await request(owner, 'DELETE', autoPath, {revision: active.revision})).status, 200)
    for (const endpoint of ['', '/content', '/draft', '/development']) {
      assert.equal((await request(owner, 'GET', autoPath + endpoint)).status, 404)
    }
    assert.equal((await request(owner, 'POST', autoPath + '/activate', {version: 1})).status, 404)
    assert.equal(await apps.activate(auto.id, 1), false)
    await assert.rejects(lightAppSpaceTool(apps, space, 'light_app_get_draft', {appId:auto.id}), /当前空间/)
    assert.equal((await apps.releases(auto.id)).length, 1)
    assert.equal((await apps.calls(auto.id)).length, 1)

  } finally {
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await db.end()
  }
})

test('MCP capability validates read-only annotation and parameters before sending tools/call', async () => {
  const requests = []
  let readOnlyHint = true
  const fetcher = async (_, options) => {
    if (options.method === 'DELETE') return new Response(null, { status: 204 })
    const request = JSON.parse(options.body)
    requests.push(request.method)
    if (!request.id) return new Response(null, { status: 202 })
    const result = {
      initialize: { protocolVersion: '2025-03-26' },
      'tools/list': { tools: [{ name:'read', annotations:{ readOnlyHint },
        inputSchema:{ type:'object', required:['product'], properties:{ product:{type:'string'} }, additionalProperties:false } }] },
      'tools/call': { structuredContent: { items: ['申请表'] } },
    }[request.method]
    return new Response(`data: ${JSON.stringify({ jsonrpc:'2.0', id:request.id, result })}\n\n`,
      { headers:{ 'content-type':'text/event-stream', 'mcp-session-id':'test' } })
  }
  const execute = input => callLightAppMcp({ url:'http://fixture/mcp', token:'test', toolName:'read', input, fetcher })
  await callLightAppMcp({ url:'http://fixture/mcp', token:'test', toolName:'read', checkOnly:true, fetcher })
  assert.equal(requests.includes('tools/call'),false)
  assert.deepEqual(await execute({ product:'A' }), { items:['申请表'] })
  await assert.rejects(execute({ product:1 }), /参数/)
  readOnlyHint = false
  await assert.rejects(execute({ product:'B' }), /只读/)
  assert.equal(requests.filter(method => method === 'tools/call').length,1)
})
