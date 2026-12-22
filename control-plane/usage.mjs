import { randomUUID } from 'node:crypto'

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const knowledgeLabels={
  'knowledge-draft':'知识库整理','knowledge-index':'知识库索引',
  'knowledge-search':'知识库检索','knowledge-probe':'知识模型检测'
}
const systemUsageLabels={...knowledgeLabels,schedule:'定时任务','session-title':'会话标题生成',compaction:'上下文压缩',subagent:'子智能体',webhook:'Webhook', 'team-message':'团队消息'}
const systemUsageSources=Object.keys(systemUsageLabels)
const spaceSources=['web','api',...systemUsageSources.filter(key=>!Object.hasOwn(knowledgeLabels,key))]
const systemUsageSourceSql=systemUsageSources.map(source=>"'"+source+"'").join(',')
export function usageEvent(input, now=Date.now()) {
  const text=(value,max=200)=>typeof value==='string'&&value.length<=max?value:''
  const count=value=>value===null||value===undefined?null:Number.isSafeInteger(value)&&value>=0?value:NaN
  const occurredAt=new Date(input.occurredAt)
  if(!uuid.test(input.id)||!Number.isFinite(occurredAt.getTime())||occurredAt.getTime()>now+300000)throw Error('用量事件标识或时间无效')
  const value={reason:['missing_actor','no_origin','missing_request','ambiguous','session_mismatch'].includes(input.reason)?input.reason:null,requestId:text(input.requestId),source:spaceSources.includes(input.source)?input.source:'unknown',id:input.id,occurredAt:occurredAt.toISOString(),sessionId:text(input.sessionId),provider:text(input.provider),model:text(input.model),userId:uuid.test(input.userId)?input.userId:null,
    inputTokens:count(input.inputTokens),outputTokens:count(input.outputTokens),totalTokens:count(input.totalTokens),cacheReadTokens:count(input.cacheReadTokens),cacheWriteTokens:count(input.cacheWriteTokens),durationMs:count(input.durationMs),result:input.result,quality:input.quality}
  if(!value.provider||!value.model||!['success','error','cancelled'].includes(value.result)||!['reported','estimated','unknown'].includes(value.quality)||Object.values(value).some(v=>typeof v==='number'&&Number.isNaN(v)))throw Error('用量事件字段无效')
  if(value.quality==='unknown'){for(const k of ['inputTokens','outputTokens','totalTokens','cacheReadTokens','cacheWriteTokens'])value[k]=null}
  return value
}
export function usageQuery(params, now=new Date()) {
  const from=new Date(params.get('from')||new Date(now.getTime()-30*86400000)),to=new Date(params.get('to')||now)
  const cutoff=new Date(now);cutoff.setUTCFullYear(cutoff.getUTCFullYear()-1)
  if(!Number.isFinite(+from)||!Number.isFinite(+to)||from>to)throw Error('查询时间范围无效')
  const group=params.get('group')||'user';if(!['user','subject','app','api','space','model','tenant','detail'].includes(group))throw Error('统计维度无效')
  const page=Number(params.get('page')||1),pageSize=Number(params.get('pageSize')||20)
  if(!Number.isInteger(page)||page<1||page>1000000||![20,50,100].includes(pageSize))throw Error('分页参数无效')
  const filters={}
  for(const key of ['userId','spaceId','tenantId','appId','apiId']){
    const value=params.get(key)
    if(!value)continue
    const usageGroup=key==='userId'&&(value==='anonymous'||value==='unattributed'||value==='unattributed:other'||systemUsageSources.some(source=>value==='system:'+source))
    if(!usageGroup&&!uuid.test(value))throw Error('筛选标识无效')
    filters[key]=value
  }
  const subject=params.get('subject')
  if(subject){
    const [kind,id,...rest]=subject.split(':')
    if(rest.length||!((['app','api','user'].includes(kind)&&uuid.test(id)) ||
       (kind==='system'&&systemUsageSources.includes(id)) || subject==='unattributed:other'))throw Error('归属对象无效')
    filters.subject=subject
  }
  return {from:new Date(Math.max(+from,+cutoff)),to,group,page,pageSize,filters,model:(params.get('model')||'').trim().slice(0,200),provider:(params.get('provider')||'').trim().slice(0,200),search:(params.get('q')||'').trim().slice(0,200)}
}
export async function initializeUsage(pool){await pool.query(`CREATE TABLE IF NOT EXISTS model_usage_events (
 id uuid NOT NULL, space_id uuid NOT NULL, tenant_id uuid NOT NULL, user_id uuid,
 space_name text NOT NULL,tenant_name text NOT NULL,user_name text,session_id text NOT NULL,
 provider text NOT NULL,model text NOT NULL,occurred_at timestamptz NOT NULL,
 input_tokens bigint,output_tokens bigint,total_tokens bigint,cache_read_tokens bigint,cache_write_tokens bigint,
 duration_ms bigint,result text NOT NULL CHECK(result IN ('success','error','cancelled')),
  quality text NOT NULL CHECK(quality IN ('reported','estimated','unknown')),received_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(space_id,id));
 ALTER TABLE model_usage_events ADD COLUMN IF NOT EXISTS space_version text NOT NULL DEFAULT '';
 ALTER TABLE model_usage_events ADD COLUMN IF NOT EXISTS request_id text NOT NULL DEFAULT '';
 ALTER TABLE model_usage_events ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'unknown';
 ALTER TABLE model_usage_events ADD COLUMN IF NOT EXISTS app_id uuid;
 ALTER TABLE model_usage_events ADD COLUMN IF NOT EXISTS app_name text;
 ALTER TABLE model_usage_events ADD COLUMN IF NOT EXISTS api_id uuid;
 ALTER TABLE model_usage_events ADD COLUMN IF NOT EXISTS api_name text;
 ALTER TABLE model_usage_events ADD COLUMN IF NOT EXISTS library_id uuid;
 ALTER TABLE model_usage_events ADD COLUMN IF NOT EXISTS library_name text;
 ALTER TABLE model_usage_events ADD COLUMN IF NOT EXISTS attribution_reason text;
 CREATE TABLE IF NOT EXISTS usage_task_origins (
   space_id uuid NOT NULL,tenant_id uuid NOT NULL,session_id text NOT NULL,request_id text NOT NULL,
   app_id uuid,app_name text,api_id uuid,api_name text,actor_id uuid,created_at timestamptz NOT NULL DEFAULT now(),
   PRIMARY KEY(space_id,session_id,request_id));
 CREATE INDEX IF NOT EXISTS usage_origin_time_idx ON usage_task_origins(created_at);
 CREATE INDEX IF NOT EXISTS usage_app_time_idx ON model_usage_events(app_id,occurred_at) WHERE app_id IS NOT NULL;
 CREATE INDEX IF NOT EXISTS usage_api_time_idx ON model_usage_events(api_id,occurred_at) WHERE api_id IS NOT NULL;
 CREATE INDEX IF NOT EXISTS usage_prompt_actor_idx ON audit_logs
   (target_instance_id,(details->>'sessionId'),(details->>'requestId')) WHERE action='user_chat_input';
 CREATE INDEX IF NOT EXISTS usage_time_idx ON model_usage_events(occurred_at);
 CREATE INDEX IF NOT EXISTS usage_user_time_idx ON model_usage_events(user_id,occurred_at);
 CREATE INDEX IF NOT EXISTS usage_space_time_idx ON model_usage_events(space_id,occurred_at);
 CREATE INDEX IF NOT EXISTS usage_tenant_time_idx ON model_usage_events(tenant_id,occurred_at);`)}
// Only the control plane creates dispatch records. Never accept app/API attribution from a space payload.
async function resolveOrigin(client, instance, e) {
  const keys=[instance.id,instance.tenantId,e.sessionId,e.requestId]
  if(e.sessionId && e.requestId && ['api','compaction','unknown'].includes(e.source)){
    const task=(await client.query(`SELECT actor_id,app_id,app_name,api_id,api_name FROM usage_task_origins
      WHERE space_id=$1 AND tenant_id=$2 AND session_id=$3 AND request_id=$4`,keys)).rows[0]
    if(task)return {...task,trusted:true,reason:'dispatch'}
  }
  if(e.source==='api')return {reason:'unmatched_api'}
  if(systemUsageSources.includes(e.source) && e.source!=='compaction')return {reason:'system'}
  if(e.sessionId && e.requestId){
    const audit=(await client.query(`SELECT DISTINCT actor_user_id,details->>'tenantId' AS tenant
      FROM audit_logs WHERE target_instance_id=$1 AND action='user_chat_input'
        AND details->>'sessionId'=$2 AND details->>'requestId'=$3 LIMIT 2`,
      [instance.id,e.sessionId,e.requestId])).rows
    if(audit.length){
      const actor=audit[0].actor_user_id
      if(audit.length!==1 || audit[0].tenant!==instance.tenantId || (e.userId && e.userId!==actor))
        return {reason:'identity_conflict'}
      return {actor_id:actor,trusted:true,reason:'prompt_audit'}
    }
  }
  // Legacy agents did not send a request ID. Keep the existing same-tenant check for those events.
  if(e.userId && !e.requestId && !e.reason && e.source==='unknown' && (!instance.version || instance.version.startsWith('0.1.5')))return {actor_id:e.userId,reason:'legacy_actor'}
  return {reason:e.reason || (e.requestId?'missing_audit':e.source==='compaction'?'system':e.source==='web'?'missing_request':'no_origin')}
}

async function insertUsage(client,instance,e,origin){
  const user=origin.actor_id?(await client.query(`SELECT id,display_name,username FROM users
    WHERE id=$1 AND (tenant_id=$2 OR (role='platform_admin' AND $3::boolean))`,
    [origin.actor_id,instance.tenantId,origin.trusted===true])).rows[0]:null
  const reason=origin.actor_id&&!user?'invalid_actor':origin.reason
  const result=await client.query(`INSERT INTO model_usage_events(id,space_id,tenant_id,user_id,space_name,tenant_name,user_name,session_id,provider,model,occurred_at,input_tokens,output_tokens,total_tokens,cache_read_tokens,cache_write_tokens,duration_ms,result,quality,space_version,request_id,source,
      app_id,app_name,api_id,api_name,attribution_reason,library_id,library_name)
    SELECT $1,$2,$3,$4,$5,t.name,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28
    FROM tenants t WHERE t.id=$3 AND $10::timestamptz>=now()-interval '1 year'
    ON CONFLICT(space_id,id) DO NOTHING`,[e.id,instance.id,instance.tenantId,user?.id||null,instance.name,
      user?`${user.display_name} (${user.username})`:null,e.sessionId,e.provider,e.model,e.occurredAt,e.inputTokens,e.outputTokens,
      e.totalTokens,e.cacheReadTokens,e.cacheWriteTokens,e.durationMs,e.result,e.quality,instance.version||'',e.requestId,e.source,
      origin.app_id,origin.app_name,origin.api_id,origin.api_name,reason,origin.library_id,origin.library_name])
  return result.rowCount
}

export async function ingestUsage(pool,instance,events){
 if(!Array.isArray(events)||events.length>100)throw Error('每批最多 100 条用量事件')
 const rows=events.map(e=>usageEvent(e)),client=await pool.connect();let accepted=0
 try{await client.query('BEGIN')
  for(const e of rows)accepted+=await insertUsage(client,instance,e,await resolveOrigin(client,instance,e))
  await client.query('COMMIT');return accepted
 }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
}

// A storage retry must reuse the event ID and never replay the model request.
export async function persistUsage(write, eventId) {
  for (let attempt=0; attempt<2; attempt++) {
    try { return await write() }
    catch { if (attempt) console.error('模型用量写入失败', eventId) }
  }
}

// The existing compound primary key requires a namespace even for non-space tasks.
// Reserve the nil UUID for platform operations. Never borrow a library owner's space.
const platformScope = '00000000-0000-0000-0000-000000000000'
export function knowledgeRecorder(pool, source, {library, tenantId, spaceId, userId, requestId=randomUUID()}) {
  if (!Object.hasOwn(knowledgeLabels,source)) throw Error('未知知识任务')
  return async event => {
    const id=randomUUID()
    await persistUsage(async () => {
      const instance=spaceId
        ? (await pool.query('SELECT id,name,version,tenant_id AS "tenantId" FROM instances WHERE id=$1 AND tenant_id=$2',
          [spaceId,tenantId])).rows[0]
        : {id:platformScope,name:'平台任务（无空间）',tenantId}
      if (!instance || (library && library.tenant_id!==tenantId)) throw Error('知识任务租户不匹配')
      const e=usageEvent({...event,id,requestId,sessionId:''})
      return insertUsage(pool,instance,{...e,source},{
        library_id:library?.id,library_name:library?.name,actor_id:userId,reason:userId?'knowledge_user':'system'
      })
    },id)
  }
}

// A direct model operation has exactly one provider request per app call.
export async function recordAppUsage(pool,instance,callId,event){
  const origin=(await pool.query(`SELECT c.actor_id,a.id AS app_id,a.name AS app_name FROM light_app_calls c
    JOIN light_apps a ON a.id=c.app_id JOIN instances i ON i.id=a.instance_id
    WHERE c.id=$1 AND a.instance_id=$2 AND i.tenant_id=$3 AND c.target->>'kind'='model'`,
    [callId,instance.id,instance.tenantId])).rows[0]
  if(!origin)throw Error('未找到轻应用模型调用记录')
  const e=usageEvent({...event,id:callId,requestId:callId,sessionId:''})
  return insertUsage(pool,instance,{...e,source:'app'},{...origin,trusted:true,reason:'direct_app'})
}

// A failed identity check on a user-triggered compaction must remain visible.
const isSystem=`(source IN (${systemUsageSourceSql}) AND (attribution_reason IS NULL OR attribution_reason='system'))`
const unresolved=`user_id IS NULL AND app_id IS NULL AND api_id IS NULL AND NOT ${isSystem}`
const aggregate=`count(*)::int AS calls,count(*) FILTER(WHERE result='error')::int AS errors,count(*) FILTER(WHERE result='cancelled')::int AS cancelled,
 count(*) FILTER(WHERE quality='unknown' OR total_tokens IS NULL)::int AS unknown,
 count(*) FILTER(WHERE quality='estimated')::int AS estimated,
 sum(input_tokens)::text AS "inputTokens",sum(output_tokens)::text AS "outputTokens",sum(total_tokens)::text AS "totalTokens",
 sum(cache_read_tokens)::text AS "cacheReadTokens",sum(cache_write_tokens)::text AS "cacheWriteTokens",
 count(*) FILTER(WHERE input_tokens IS NULL)::int AS "unknownInput",count(*) FILTER(WHERE output_tokens IS NULL)::int AS "unknownOutput",
 count(*) FILTER(WHERE cache_read_tokens IS NULL)::int AS "unknownCacheRead",count(*) FILTER(WHERE cache_write_tokens IS NULL)::int AS "unknownCacheWrite",
 count(*) FILTER(WHERE duration_ms IS NULL)::int AS "unknownDuration",
 round(avg(duration_ms))::text AS "avgDurationMs",
 round(percentile_cont(0.5) WITHIN GROUP(ORDER BY duration_ms))::text AS "p50DurationMs",
 round(percentile_cont(0.95) WITHIN GROUP(ORDER BY duration_ms))::text AS "p95DurationMs",
 round(percentile_cont(0.99) WITHIN GROUP(ORDER BY duration_ms))::text AS "p99DurationMs"`
const subjectKey=`COALESCE('app:'||app_id::text,'api:'||api_id::text,'user:'||user_id::text,
 CASE WHEN ${isSystem} THEN 'system:'||source ELSE 'unattributed:other' END)`
const usageLabel=`COALESCE('应用 · '||app_name,'接口 · '||api_name,user_name, CASE WHEN ${isSystem} THEN CASE source
 `+Object.entries(systemUsageLabels).map(([source,label])=>`WHEN '${source}' THEN '${label}'`).join(' ')+`
 END ELSE '未归属' END)`
export async function queryUsage(pool,params){
 const q=usageQuery(params),values=[q.from,q.to],conditions=['occurred_at >= $1','occurred_at <= $2',"occurred_at >= now()-interval '1 year'"]
 if(q.group==='app')conditions.push('app_id IS NOT NULL')
 if(q.group==='api')conditions.push('api_id IS NOT NULL')
 if(q.filters.subject){values.push(q.filters.subject);conditions.push(`${subjectKey}=$${values.length}`)}
 for(const [key,column] of [['userId','user_id'],['spaceId','space_id'],['tenantId','tenant_id'],['appId','app_id'],['apiId','api_id']]){
  const value=q.filters[key]
  if(!value)continue
  if(value==='anonymous'){
   conditions.push('user_id IS NULL AND (app_id IS NOT NULL OR api_id IS NOT NULL)')
  }else if(value==='unattributed'){
   conditions.push('user_id IS NULL AND app_id IS NULL AND api_id IS NULL')
  }else if(value==='unattributed:other'){
   conditions.push(unresolved)
  }else if(value.startsWith('system:')){
   values.push(value.slice('system:'.length))
   conditions.push(`user_id IS NULL AND app_id IS NULL AND api_id IS NULL AND ${isSystem} AND source=$${values.length}`)
  }else{
   values.push(value)
   conditions.push(`${column}=$${values.length}`)
  }
 }
 if(q.model){values.push(q.model);conditions.push(`model=$${values.length}`)}
 if(q.provider){values.push(q.provider);conditions.push(`provider=$${values.length}`)}
 if(q.search){values.push('%'+q.search.replace(/[\\%_]/g,'\\$&')+'%');conditions.push(`(app_name ILIKE $${values.length} OR library_name ILIKE $${values.length} OR api_name ILIKE $${values.length} OR user_name ILIKE $${values.length} OR space_name ILIKE $${values.length} OR tenant_name ILIKE $${values.length} OR model ILIKE $${values.length} OR session_id ILIKE $${values.length} OR request_id ILIKE $${values.length})`)}
 const where='WHERE '+conditions.join(' AND ')
 const dimensions={
  subject:[subjectKey,`max(${usageLabel})`],
  user:[`COALESCE(user_id::text, CASE WHEN app_id IS NOT NULL OR api_id IS NOT NULL THEN 'anonymous'
    WHEN ${isSystem} THEN 'system:' || source ELSE 'unattributed:other' END)`,
    `max(CASE WHEN user_id IS NOT NULL THEN user_name WHEN app_id IS NOT NULL OR api_id IS NOT NULL THEN '无个人身份' ELSE ${usageLabel} END)`],
  app:['app_id::text','max(app_name)'],api:['api_id::text','max(api_name)'],
  space:['space_id::text','max(space_name)'],tenant:['tenant_id::text','max(tenant_name)'],model:["provider || '/' || model","provider || '/' || model"]
 }
 const summary=(await pool.query(`SELECT ${aggregate},
   count(*) FILTER (WHERE ${unresolved})::int AS "unattributedCalls",
   sum(total_tokens) FILTER (WHERE ${unresolved})::text AS "unattributedTokens"
   FROM model_usage_events ${where}`,values)).rows[0]
 const group=q.group==='detail'?'':`GROUP BY ${dimensions[q.group][0]}`
 const total=Number((await pool.query(`SELECT count(*)::int AS total FROM (SELECT 1 FROM model_usage_events ${where} ${group}) x`,values)).rows[0].total)
 const page=Math.min(q.page,Math.max(1,Math.ceil(total/q.pageSize)))
 const select=q.group==='detail'?`id,library_id AS "libraryId",library_name AS "libraryName",app_id AS "appId",app_name AS "appName",api_id AS "apiId",api_name AS "apiName",attribution_reason AS "attributionReason",space_version AS "spaceVersion",request_id AS "requestId",source,space_id AS "spaceId",tenant_id AS "tenantId",user_id AS "userId",space_name AS "spaceName",tenant_name AS "tenantName",user_name AS "userName",${usageLabel} AS "usageLabel",session_id AS "sessionId",provider,model,occurred_at AS "occurredAt",input_tokens::text AS "inputTokens",output_tokens::text AS "outputTokens",total_tokens::text AS "totalTokens",cache_read_tokens::text AS "cacheReadTokens",cache_write_tokens::text AS "cacheWriteTokens",duration_ms::text AS "durationMs",result,quality`:`${dimensions[q.group][0]} AS id,${dimensions[q.group][1]} AS name,${aggregate}`
 const rows=(await pool.query(`SELECT ${select} FROM model_usage_events ${where} ${group} ORDER BY ${q.group==='detail'?'occurred_at DESC,id':'calls DESC,id'} LIMIT $${values.length+1} OFFSET $${values.length+2}`,[...values,q.pageSize,(page-1)*q.pageSize])).rows
 const trend=(await pool.query(`SELECT to_char(occurred_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS day,${aggregate} FROM model_usage_events ${where} GROUP BY day ORDER BY day`,values)).rows
 const providers=(await pool.query("SELECT DISTINCT provider FROM model_usage_events WHERE occurred_at>=now()-interval '1 year' ORDER BY provider LIMIT 1000")).rows.map(r=>r.provider)
 return {rows,summary,trend,providers,total,page,pageSize:q.pageSize,from:q.from,to:q.to}
}
export async function pruneUsage(pool){await pool.query("DELETE FROM usage_task_origins WHERE created_at<now()-interval '1 year'");return (await pool.query("DELETE FROM model_usage_events WHERE occurred_at < now()-interval '1 year'")).rowCount}
