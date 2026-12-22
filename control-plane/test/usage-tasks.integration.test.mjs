import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { knowledgeRecorder } from '../usage.mjs'
import { ApiRunWorker } from '../api-runner.mjs'

test('app and API dispatch keeps distinct actors and snapshots across async delivery', {skip:!process.env.TEST_DATABASE_URL}, async () => {
  const schema='usage_'+randomUUID().replaceAll('-','')
  const admin=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL})
  await admin.query('CREATE SCHEMA '+schema)
  const url=new URL(process.env.TEST_DATABASE_URL)
  url.searchParams.set('options','-c search_path='+schema)
  process.env.DATABASE_URL=url.href
  const store=await import('../store.mjs'),db=new pg.Pool({connectionString:url.href})
  try {
    await store.initialize({adminUsername:'admin',adminPasswordHash:'hash'})
    const tenantId=randomUUID(), instanceId=randomUUID(), actor=randomUUID(), owner=randomUUID()
    const instance={id:instanceId,name:'运维空间',tenantId,version:'0.2.1'}
    const definitionId=randomUUID(),releaseId=randomUUID(),credentialId=randomUUID()
    await db.query("INSERT INTO tenants(id,name,code) VALUES($1,'租户',$2)",[tenantId,randomUUID()])
    for(const id of [actor,owner])await db.query("INSERT INTO users(id,username,display_name,role,tenant_id,password_hash) VALUES($1,$2,'用户','member',$3,'hash')",[id,randomUUID(),tenantId])
    await db.query("INSERT INTO instances(id,name,slug,version,image,tenant_id,status) VALUES($1,'运维空间',$2,'0.2.1','test',$3,'running')",[instanceId,randomUUID(),tenantId])
    await db.query("INSERT INTO api_definitions(id,slug,name,instance_id,owner_user_id,status,created_by) VALUES($1,$2,'巡检接口',$3,$4,'published',$4)",[definitionId,randomUUID(),instanceId,owner])
    await db.query("INSERT INTO api_releases(id,api_definition_id,version,contract,documentation,published_by) VALUES($1,$2,1,'{}','{}',$3)",[releaseId,definitionId,owner])
    await db.query("INSERT INTO api_credentials(id,instance_id,name,key_prefix,secret_hash,created_by) VALUES($1,$2,'test',$3,$4,$5)",[credentialId,instanceId,randomUUID(),store.apiKeyHash('test-secret'),owner])
    const app={...await store.lightApps.create(instanceId,'巡检看板',{}),active_version:1}
    const start=(kind,id)=>store.lightApps.startCall({app,user:id?{id}:null,operation:'go',target:{kind}})
    const sessionId='shared'
    const dispatch=async appCall=>{
      const id=randomUUID()
      await store.createApiRun({id,requestId:randomUUID(),instanceId,apiReleaseId:releaseId,credentialId,input:{},maxQueueSize:10,appCall})
      assert.equal((await store.claimApiRun()).id,id)
      let prompt
      const worker=new ApiRunWorker({store,ensureInstanceReady:async()=>{},adapterFor:async()=>({
        createSession:async()=>({sessionId}),prompt:async args=>{prompt=args},
        async *follow(){
          yield {type:'snapshot'}
          yield {type:'event',event:{type:'assistant/message',data:{message:{content:[{type:'text',text:'{}'}]}}}}
          yield {type:'event',event:{type:'turn/end',data:{reason:{kind:'completed'}}}}
        }
      })})
      await worker.execute(id)
      assert.equal(prompt.requestId,id)
      return id
    }
    const appRun=await dispatch({id:await start('api',actor),lookupHash:'test'})
    const external=await dispatch()
    const direct=await start('model')
    const event=(requestId,source='api')=>({id:randomUUID(),sessionId,requestId,source,provider:'demo',model:'model',
      occurredAt:new Date().toISOString(),totalTokens:10,quality:'reported',result:'success',appId:randomUUID(),userId:owner})
    assert.equal(await store.recordLightAppUsage(instance,direct,event('')),1)
    assert.equal(await store.recordLightAppUsage(instance,direct,event('')),0)
    await db.query("UPDATE light_apps SET name='已更名' WHERE id=$1",[app.id])
    await db.query("UPDATE api_definitions SET name='已更名' WHERE id=$1",[definitionId])
    const events=[event(appRun),event(appRun,'compaction'),event(external),event('missing'),{...event(appRun),sessionId:'other'}]
    assert.equal(await store.recordModelUsage(instance,events),5)
    assert.equal(await store.recordModelUsage(instance,events),0)
    const query=(group,filters={})=>store.modelUsage(new URLSearchParams({group,...filters}))
    const subjects=await query('subject')
    assert.equal(subjects.summary.totalTokens,'60')
    assert.equal(subjects.summary.unattributedCalls,2)
    assert.equal(subjects.summary.unattributedTokens,'20')
    assert.equal((await query('detail',{q:appRun})).total,3)
    assert.deepEqual(Object.fromEntries(subjects.rows.map(r=>[r.id,r.calls])),{
      ['app:'+app.id]:3,['api:'+definitionId]:1,'unattributed:other':2,
    })
    assert.equal((await query('app')).rows[0].name,'巡检看板')
    assert.equal((await query('api')).rows[0].name,'巡检接口')
    assert.equal((await query('api')).summary.totalTokens,'30')
    assert.equal((await query('detail',{userId:actor})).total,2)
    assert.equal((await query('detail',{userId:owner})).total,0)
    assert.equal((await query('detail',{userId:'anonymous'})).total,2)
    assert.equal((await query('detail',{appId:app.id,apiId:definitionId})).total,2)
    assert.equal((await query('detail',{subject:'api:'+definitionId})).rows[0].userId,null)
    assert.equal((await query('detail',{subject:'unattributed:other'})).rows[0].attributionReason,'unmatched_api')
    const builder=randomUUID()
    await store.registerBuilderUsage(instance,{id:actor},sessionId,builder)
    await store.recordModelUsage(instance,[event(builder,'unknown')])
    assert.equal((await query('detail',{subject:'user:'+actor})).total,1)

    const library={id:randomUUID(),name:'运维手册',tenant_id:tenantId}
    const draft=knowledgeRecorder(db,'knowledge-draft',{tenantId,library})
    await draft(event(''))
    await draft(event(''))
    await knowledgeRecorder(db,'knowledge-search',{tenantId,spaceId:instanceId})(event(''))
    await knowledgeRecorder(db,'knowledge-probe',{tenantId,userId:actor,library})(event(''))
    const jobs=await query('detail',{subject:'system:knowledge-draft'})
    assert.equal(jobs.summary.totalTokens,'20')
    assert.equal(jobs.rows[0].requestId,jobs.rows[1].requestId)
    assert.equal(jobs.rows[0].libraryName,library.name)
    assert.equal(jobs.rows[0].userId,null)
    assert.equal(jobs.summary.unattributedCalls,0)
    assert.equal((await query('detail',{subject:'system:knowledge-search'})).rows[0].spaceId,instanceId)
    assert.equal((await query('detail',{q:library.name,userId:actor})).total,1)
  } finally {
    await store.close();await db.end()
    await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end()
  }
})
