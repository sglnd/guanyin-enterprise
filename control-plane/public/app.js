import { initLightApps } from './app-light-apps.js';
import { initKnowledge } from './app-knowledge.js';
import { strongPassword, passwordRule } from './app-password-policy.js';
import {usageNumber,usageCompact,usageCacheRate,usageCsv} from './app-usage-utils.js';
const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)]
let me,overview={users:[],tenants:[],versions:[]},userInstances=[],adminInstances=[],mcpServers=[],mcpCanManage=false,apiDefinitions=[],apiCanManage=false,apiCatalog={instances:[],users:[],members:{}},selectedApi,selectedSpace,auditUser,spaceMembers=[],poll,auditOffset=0,adminAuditOffset=0,adminAuditPageSize=20
let adminPage=1,adminPageSize=20,adminTotal=0,adminStats={},adminSequence=0,userPage=1,userPageSize=20,userTotal=0,userSequence=0,searchTimer,deleteTarget,identityDeleteTarget
const pageSize=20,statusName={deleting:'删除中',running:'运行中',starting:'启动中',provisioning:'创建中',stopped:'已休眠',stopping:'休眠中',error:'异常'},roleName=r=>({platform_admin:'平台管理员',tenant_admin:'租户管理员',member:'普通用户'})[r]||r,accessName={owner:'负责人',operator:'运维者',member:'成员'}
const actionNames={session_delete:'删除会话',user_chat_input:'用户聊天输入',model_provider_create:'新增模型提供方',model_provider_update:'修改模型提供方',model_provider_delete:'删除模型提供方',space_models_update:'空间模型接入',user_delete:'删除用户',tenant_update:'修改租户',tenant_delete:'删除租户',user_login:'登录',user_logout:'退出',user_create:'创建用户',user_update:'修改用户信息',user_password_change:'用户修改密码',user_password_reset:'初始化密码',dsh_enter:'进入工作空间',dsh_operation:'DSH 操作',instance_start:'启动空间',instance_stop:'停止空间',space_delete:'删除空间',space_delete_requested:'开始删除空间',space_create:'创建空间',space_update:'修改空间',space_member_set:'设置空间成员',space_member_remove:'移除空间成员',mcp_create:'新增 MCP',mcp_update:'修改 MCP',space_mcp_connect:'空间接入 MCP',space_mcp_disconnect:'空间取消 MCP',api_definition_ai_generate:'AI 生成接口建议',api_definition_create:'新增接口',api_definition_update:'修改接口',api_definition_validate:'校验接口',api_definition_publish:'发布接口',api_definition_retire:'下线接口',api_credential_create:'创建接口凭证',api_credential_grant:'授权接口凭证',api_credential_revoke:'撤销接口凭证',api_credential_enable:'启用接口凭证',api_credential_disable:'停用接口凭证',admin_impersonation_start:'管理员代入访问',admin_instance_start:'管理员启动空间',admin_instance_stop:'管理员停止空间'}
async function request(path,options={}){const response=await fetch(path,{headers:{'content-type':'application/json'},...options}),data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'请求失败');return data}
function esc(value=''){const div=document.createElement('div');div.textContent=String(value);return div.innerHTML.replaceAll('"','&quot;').replaceAll("'",'&#39;')}
function toast(message,type='success'){const item=document.createElement('div');item.className=`toast ${type==='error'?'error-toast':''}`;item.textContent=message;$('#toast-region').append(item);setTimeout(()=>item.remove(),3600)}
function confirmAction(title,message,label='确认',danger=false){return new Promise(resolve=>{const d=$('#confirm-dialog'),done=value=>{d.close();resolve(value)};$('#confirm-title').textContent=title;$('#confirm-message').textContent=message;$('#confirm-accept').textContent=label;$('#confirm-accept').classList.toggle('danger',danger);$('#confirm-cancel').onclick=()=>done(false);$('#confirm-accept').onclick=()=>done(true);d.oncancel=e=>{e.preventDefault();done(false)};d.showModal()})}
function showLogin(){loadLightApps.reset();loadKnowledge.reset();$('#change-password').classList.add('hidden');clearTimeout(poll);$('#login').classList.remove('hidden');$('#app').classList.add('hidden')}
function showLicense(license){showLogin();$('#license-form').classList.remove('hidden');$('#login-form').classList.add('hidden');$('#license-message').textContent=license.message||'请输入客户名称和 License';if(license.customerName)$('#license-form').elements.customerName.value=license.customerName}
function showLicensedLogin(license){showLogin();$('#license-form').classList.add('hidden');$('#login-form').classList.remove('hidden');$('#licensed-customer').textContent=`${license.customerName} · License 有效期至 ${new Date(license.expiresAt).toLocaleDateString()}`}
function showApp(){loadKnowledge.reset();document.querySelectorAll('.knowledge-nav').forEach(el=>el.classList.toggle('hidden',!me.knowledgeEnabled));if(me.mustChangePassword){clearTimeout(poll);$('#login').classList.add('hidden');$('#app').classList.add('hidden');$('#change-password').classList.remove('hidden');$('#change-password-form').reset();$('#change-password-error').textContent='';return;}$('#change-password').classList.add('hidden');$('#login').classList.add('hidden');$('#app').classList.remove('hidden');$('#display-name').textContent=me.displayName;$('#tenant-name').textContent=me.tenantName||'观因平台';$('#avatar').textContent=me.displayName[0];$('#runtime-version').textContent='运行核心';$$('.admin-only').forEach(el=>el.classList.toggle('hidden',me.role!=='platform_admin'));$$('.mcp-manager-only').forEach(el=>el.classList.toggle('hidden',me.role!=='platform_admin'&&!me.mcpAdmin));const returnTo=new URLSearchParams(location.search).get('returnTo');if(returnTo&&/^(?:\/light-app\/[0-9a-f-]{36}\/(?:preview\/)?|\/workspace-apps\/[0-9a-f-]{36}\/(?:\?app=[0-9a-f-]{36})?)$/i.test(returnTo)){location.replace(returnTo);return}const appId=new URLSearchParams(location.search).get('app');if(appId&&/^[0-9a-f-]{36}$/i.test(appId)){navigate('light-apps',undefined,appId);return}const scope=new URLSearchParams(location.search).get('appSpace');if(scope&&/^[0-9a-f-]{36}$/i.test(scope)){navigate('light-apps',scope);return}navigate('instances')}
function schedule(loader,items){clearTimeout(poll);if(items.some(x=>['starting','provisioning','stopping'].includes(x.status)))poll=setTimeout(loader,3000)}
function summary(root,items){$(root).innerHTML=items.map(x=>`<div class="summary-item"><span>${esc(x[0])}</span><strong>${esc(x[1])}</strong><small>${esc(x[2])}</small></div>`).join('')}
function card(x,admin=false){if(x.status==='deleting')return `<article class="instance-card"><h3>${esc(x.name)}</h3><span class="status">删除中</span><p>空间已停止接入，若清理中断可重试。PVC 数据保留。</p>${admin?`<button class="manage-space" data-id="${x.id}">管理</button>`:''}</article>`;const busy=['starting','provisioning','stopping'].includes(x.status),identity=admin?`${x.memberCount||0} 位成员`:accessName[x.accessRole],canManage=admin||['owner','operator'].includes(x.accessRole),primary=x.status==='running'?(admin?`<button class="impersonate primary" data-id="${x.id}" data-name="${esc(x.name)}">代入访问</button>`:`<button class="enter primary" data-id="${x.id}">进入空间</button>`):`<button class="wake primary" data-id="${x.id}" ${busy?'disabled':''}>${x.status==='stopped'?'启动空间':'重试启动'}</button>`;return `<article class="instance-card"><div class="top"><div class="instance-icon"><img src="/guanyin-logo.png" alt=""></div><span class="status ${esc(x.status)}">${esc(statusName[x.status]||x.status)}</span></div><h3>${esc(x.name)}</h3><p>${esc(x.tenant||'')} · ${esc(identity||'尚未授权成员')}</p><div class="space-policy">${x.idleTimeoutMinutes==null?'永不休眠':`空闲 ${x.idleTimeoutMinutes} 分钟休眠`}</div><div class="meta"><span>运行核心 ${esc(x.version||'-')}</span><span>${new Date(x.createdAt).toLocaleDateString()}</span></div><div class="instance-actions">${primary}${!admin?`<button class="space-light-apps" data-id="${x.id}">应用开发</button>`:''}${x.status==='running'&&canManage?`<button class="sleep" data-id="${x.id}">停止</button>`:''}${canManage?`<button class="manage-space" data-id="${x.id}">管理</button>`:''}</div></article>`}
function filtered(items,search,filters){const q=$(search).value.trim().toLowerCase(),s=$(`${filters} .active`)?.dataset.status||'all';return items.filter(x=>(!q||`${x.name} ${x.tenant||''} ${x.version||''}`.toLowerCase().includes(q))&&(s==='all'||x.status===s||(s==='transitional'&&['starting','provisioning','stopping'].includes(x.status))))}
function renderInstances(){const items=filtered(userInstances,'#instance-search','#instance-filters'),root=$('#instance-grid');root.innerHTML=items.length?items.map(x=>card(x)).join(''):'<div class="empty">没有符合当前条件的工作空间。</div>';bindCards(root,loadInstances);summary('#workspace-summary',[['已授权空间',userInstances.length,'当前账号可访问'],['运行中',userInstances.filter(x=>x.status==='running').length,'可立即进入'],['已休眠',userInstances.filter(x=>x.status==='stopped').length,'按需唤醒'],['当前身份',roleName(me.role),me.tenantName||'观因平台']])}
function renderAdmin(){const root=$('#admin-instance-grid');root.innerHTML='<button class="create-card" type="button"><span>＋</span><strong>创建工作空间</strong><small>选择租户与运行核心版本</small></button>'+(adminInstances.length?adminInstances.map(x=>card(x,true)).join(''):'<div class="empty">没有符合当前条件的空间。</div>');root.querySelector('.create-card').onclick=openCreateSpace;bindCards(root,loadAdminInstances);summary('#admin-space-summary',[['空间总数',adminStats.total||0,'全部租户'],['运行中',adminStats.running||0,'服务可用'],['已休眠',adminStats.stopped||0,'节省资源'],['成员授权',adminStats.members||0,'空间成员关系']]);renderPager('admin-instance',adminPage,adminPageSize,adminTotal)}
function renderPager(prefix,page,size,total){$(`#${prefix}-page`).textContent=`${page} / ${Math.max(1,Math.ceil(total/size))} 页 · 共 ${total} 条`;$(`#${prefix}-prev`).disabled=page<=1;$(`#${prefix}-next`).disabled=page*size>=total}
function openDeleteSpace(id){deleteTarget=adminInstances.find(x=>x.id===id);if(!deleteTarget)return;$('#delete-space-name').textContent=deleteTarget.name;$('#delete-space-confirm').value='';$('#delete-space-submit').disabled=true;$('#delete-space-message').textContent='';$('#delete-space-dialog').showModal()}
async function run(button,fn){button.disabled=true;try{await fn()}catch(e){toast(e.message,'error');button.disabled=false}}
function bindCards(root,reload){root.querySelectorAll('.space-light-apps').forEach(b=>b.onclick=()=>navigate('light-apps',b.dataset.id));root.querySelectorAll('.enter').forEach(b=>b.onclick=()=>run(b,async()=>{const r=await request(`/api/instances/${b.dataset.id}/launch`,{method:'POST'});r.location?location.href=r.location:setTimeout(reload,2000)}));root.querySelectorAll('.wake').forEach(b=>b.onclick=()=>run(b,async()=>{await request(`/api/instances/${b.dataset.id}/start`,{method:'POST'});toast('空间正在启动');setTimeout(reload,1800)}));root.querySelectorAll('.sleep').forEach(b=>b.onclick=async()=>{if(await confirmAction('停止这个空间？','空间会进入休眠状态，再次使用时可以随时唤醒。','停止空间',true))run(b,async()=>{await request(`/api/instances/${b.dataset.id}/stop`,{method:'POST'});toast('空间已进入停止流程');await reload()})});root.querySelectorAll('.impersonate').forEach(b=>b.onclick=async()=>{if(await confirmAction('管理员代入访问',`即将访问“${b.dataset.name}”，本次操作会写入审计日志。`,'继续访问'))run(b,async()=>{const r=await request(`/api/admin/instances/${b.dataset.id}/impersonate`,{method:'POST'});if(r.location)location.href=r.location;else{toast(r.message||'空间正在启动，请等待运行中后再次进入');await reload()}})});root.querySelectorAll('.delete-space').forEach(b=>b.onclick=()=>openDeleteSpace(b.dataset.id));root.querySelectorAll('.manage-space').forEach(b=>b.onclick=()=>openSpace(b.dataset.id));root.querySelectorAll('.manage-mcp').forEach(b=>b.onclick=()=>openSpaceMcp(b.dataset.id))}
async function loadInstances(){userInstances=(await request('/api/instances')).instances;const versions=[...new Set(userInstances.map(x=>x.version).filter(Boolean))];$('#runtime-version').textContent=versions.length===1?`核心 ${versions[0]}`:versions.length>1?`${versions.length} 个核心版本`:'运行核心';renderInstances();schedule(loadInstances,userInstances)}
async function loadAdminInstances(){if(me.role!=='platform_admin')return;const sequence=++adminSequence;clearTimeout(poll);const params=new URLSearchParams({page:adminPage,pageSize:adminPageSize,q:$('#admin-instance-search').value.trim(),status:$('#admin-instance-filters .active')?.dataset.status||'all'});try{const r=await request(`/api/admin/instances?${params}`);if(sequence!==adminSequence)return;adminInstances=r.instances;adminPage=r.page;adminTotal=r.total;adminStats=r.summary;renderAdmin();if($('.nav.active')?.dataset.view==='instance-admin')schedule(loadAdminInstances,adminInstances)}catch(e){if(sequence===adminSequence)toast(e.message,'error')}}
async function loadUsers(){if(me.role!=='platform_admin')return;const sequence=++userSequence,params=new URLSearchParams({page:userPage,pageSize:userPageSize,q:$('#user-search').value.trim(),tenantId:$('#user-tenant-filter').value,role:$('#user-role-filter').value,status:$('#user-status-filter').value});try{const r=await request(`/api/admin/users?${params}`);if(sequence!==userSequence)return;overview.users=r.users;userPage=r.page;userTotal=r.total;renderUsers()}catch(e){if(sequence===userSequence)toast(e.message,'error')}}

async function loadMcpServers(){const r=await request('/api/mcp-servers');mcpServers=r.servers;mcpCanManage=r.canManage;$('#mcp-create').classList.toggle('hidden',!mcpCanManage);renderMcpServers()}
function renderMcpServers(){const q=$('#mcp-search').value.trim().toLowerCase(),status=$('#mcp-filters .active')?.dataset.status||'all',items=mcpServers.filter(x=>(!q||`${x.name} ${x.serverName} ${x.url}`.toLowerCase().includes(q))&&(status==='all'||(status==='enabled')===x.enabled));summary('#mcp-summary',[['MCP 服务',mcpServers.length,'平台登记'],['已启用',mcpServers.filter(x=>x.enabled).length,'可供空间接入'],['空间接入',mcpServers.reduce((n,x)=>n+x.spaceCount,0),'绑定关系'],['敏感配置',mcpServers.filter(x=>x.hasHeaders).length,'请求头已保护']]);$('#mcp-table').innerHTML='<div class="row mcp-row head"><span>MCP 服务</span><span>连接地址</span><span>接入空间</span><span>状态</span><span>操作</span></div>'+(items.length?items.map(x=>`<div class="row mcp-row"><span><strong>${esc(x.name)}</strong><small>${esc(x.serverName)}</small></span><span class="mcp-url">${esc(x.url)}</span><span>${x.spaceCount} 个空间</span><span class="pill ${x.enabled?'':'disabled'}">${x.enabled?'已启用':'已停用'}</span><span class="row-actions"><button class="mcp-spaces" data-id="${x.id}">接入情况</button>${mcpCanManage?`<button class="mcp-edit" data-id="${x.id}">编辑</button>`:''}</span></div>`).join(''):'<div class="empty compact">暂无符合条件的 MCP 服务。</div>');$$('.mcp-edit').forEach(b=>b.onclick=()=>openMcpForm(b.dataset.id));$$('.mcp-spaces').forEach(b=>b.onclick=()=>openMcpSpaces(b.dataset.id))}
async function loadApiDefinitions(){const r=await request('/api/api-definitions');apiDefinitions=r.definitions;apiCanManage=r.canManage;$('#api-create').classList.toggle('hidden',!apiCanManage);if(apiCanManage&&!apiCatalog.instances.length)apiCatalog=await request('/api/api-catalog');renderApiDefinitions()}
function renderApiDefinitions(){const q=$('#api-search').value.trim().toLowerCase(),status=$('#api-filters .active')?.dataset.status||'all',names={draft:'草稿',validated:'已校验',published:'已发布',retired:'已下线'},items=apiDefinitions.filter(x=>(!q||`${x.name} ${x.slug} ${x.instanceName}`.toLowerCase().includes(q))&&(status==='all'||x.status===status));summary('#api-summary',[['接口总数',apiDefinitions.length,'当前可管理'],['已发布',apiDefinitions.filter(x=>x.releaseActive).length,'可授权调用'],['累计运行',apiDefinitions.reduce((n,x)=>n+x.runCount,0),'异步 Run'],['失败运行',apiDefinitions.reduce((n,x)=>n+x.failedCount,0),'需要关注']]);$('#api-table').innerHTML='<div class="row api-row head"><span>接口</span><span>所属空间</span><span>状态</span><span>调用情况</span><span>操作</span></div>'+(items.length?items.map(x=>`<div class="row api-row"><span><strong>${esc(x.name)}</strong><small>${esc(x.slug)}${x.releaseVersion?` · v${x.releaseVersion}`:''}</small></span><span><strong>${esc(x.instanceName)}</strong><small>负责人：${esc(x.ownerName)}</small></span><span class="pill ${x.releaseActive?'':'disabled'}">${esc(names[x.status]||x.status)}</span><span>${x.runCount} 次<small>${x.failedCount} 次失败</small></span><span class="row-actions">${apiCanManage&&x.status!=='retired'?`<button class="api-edit" data-id="${x.id}">编辑</button><button class="api-validate" data-id="${x.id}">校验</button><button class="api-publish" data-id="${x.id}">发布</button>`:''}${x.releaseId?`<button class="api-docs" data-id="${x.id}">文档</button>`:''}${x.releaseActive?`<button class="api-credentials" data-id="${x.id}">凭证</button>`:''}<button class="api-runs" data-id="${x.id}">运行记录</button>${apiCanManage&&x.releaseActive?`<button class="api-retire" data-id="${x.id}">下线</button>`:''}</span></div>`).join(''):'<div class="empty compact">暂无符合条件的接口。</div>');$$('.api-edit').forEach(b=>b.onclick=()=>openApiForm(b.dataset.id));$$('.api-validate').forEach(b=>b.onclick=()=>changeApiState(b,'validate'));$$('.api-publish').forEach(b=>b.onclick=()=>changeApiState(b,'publish'));$$('.api-docs').forEach(b=>b.onclick=()=>openApiDocs(b.dataset.id));$$('.api-credentials').forEach(b=>b.onclick=()=>openApiCredentials(b.dataset.id));$$('.api-runs').forEach(b=>b.onclick=()=>openApiRuns(b.dataset.id));$$('.api-retire').forEach(b=>b.onclick=()=>retireApi(b))}
function syncApiOwners(){const f=$('#api-form'),members=apiCatalog.members?.[f.elements.instanceId.value]||[];f.elements.ownerUserId.innerHTML=members.map(x=>`<option value="${x.id}">${esc(x.displayName)}（${esc(x.accessRole)}）</option>`).join('')}
async function openApiForm(id){if(!apiCanManage)return;const item=apiDefinitions.find(x=>x.id===id),f=$('#api-form'),m=item?.draftManifest||{};f.reset();f.dataset.id=id||'';$('#api-dialog-title').textContent=item?'编辑接口':'新增接口';$('#api-ai-helper').classList.toggle('hidden',!!item);if(!item){$('#api-ai-requirement').value='业务目标：\n【这个接口需要解决什么问题】\n\n调用方会提供：\n【需要传入哪些信息】\n\n希望返回：\n【希望得到哪些结果】\n\n其他要求：\n【需要使用的 Skill、MCP、数据范围或限制；没有可留空】';$('#api-ai-status').textContent='AI 只生成建议，不会自动保存或发布。'}f.elements.instanceId.innerHTML=apiCatalog.instances.map(x=>`<option value="${x.id}">${esc(x.name)}</option>`).join('');f.elements.instanceId.value=item?.instanceId||apiCatalog.instances[0]?.id||'';syncApiOwners();if(item){f.elements.name.value=item.name;f.elements.slug.value=item.slug;f.elements.description.value=item.description||'';f.elements.ownerUserId.value=item.ownerUserId}f.elements.executor.value=m.executor||'agent';f.elements.instruction.value=m.instruction||'';f.elements.inputSchema.value=JSON.stringify(m.inputSchema||{type:'object',properties:{}},null,2);f.elements.outputSchema.value=JSON.stringify(m.outputSchema||{type:'object',properties:{}},null,2);for(const k of ['maxConcurrency','maxQueueSize','queueTimeoutSeconds','executionTimeoutSeconds'])if(m[k]!=null)f.elements[k].value=m[k];f.querySelector('.form-message').textContent='';$('#api-dialog').showModal()}
async function generateApiSuggestion(){const f=$('#api-form'),button=$('#api-ai-generate'),status=$('#api-ai-status'),requirement=$('#api-ai-requirement').value.trim(),instanceId=f.elements.instanceId.value;if(requirement.length<10)return toast('请先补充接口业务需求','error');button.disabled=true;button.textContent='AI 正在设计…';status.textContent='正在调用所选空间的模型，通常需要几秒钟。';try{const {suggestion}=await request('/api/api-builder/generate',{method:'POST',body:JSON.stringify({instanceId,requirement})});for(const key of ['name','slug','description','instruction','maxConcurrency','maxQueueSize','queueTimeoutSeconds','executionTimeoutSeconds'])if(suggestion[key]!=null)f.elements[key].value=suggestion[key];f.elements.inputSchema.value=JSON.stringify(suggestion.inputSchema,null,2);f.elements.outputSchema.value=JSON.stringify(suggestion.outputSchema,null,2);status.textContent='已回填 AI 建议。请检查并修改后再保存草稿。';toast('AI 已生成接口草稿建议')}catch(error){status.textContent=error.message;toast(error.message,'error')}finally{button.disabled=false;button.textContent='✦ AI 帮你生成'}}
async function changeApiState(button,action){await run(button,async()=>{await request(`/api/api-definitions/${button.dataset.id}/${action}`,{method:'POST'});toast(action==='validate'?'接口校验通过':'接口已发布并生成文档');await loadApiDefinitions()})}
async function openApiDocs(id){const item=apiDefinitions.find(x=>x.id===id);$('#api-doc-name').textContent=item?.name||'接口文档';$('#api-doc-content').textContent='正在读取文档…';$('#api-doc-dialog').showModal();try{const r=await request(`/api/api-definitions/${id}/documentation`),content=$('#api-doc-content');content.dataset.markdown=r.release.documentation.markdown;content.dataset.openapi=JSON.stringify(r.release.documentation.openapi,null,2);showApiDoc('markdown')}catch(e){$('#api-doc-content').textContent=e.message}}
function showApiDoc(type){const content=$('#api-doc-content');content.dataset.current=type;content.textContent=content.dataset[type]||'';$('#api-doc-markdown').classList.toggle('active',type==='markdown');$('#api-doc-openapi').classList.toggle('active',type==='openapi')}
async function openApiCredentials(id){selectedApi=apiDefinitions.find(x=>x.id===id);if(!selectedApi)return;$('#api-credential-name').textContent=`${selectedApi.name} · ${selectedApi.instanceName}`;$('#api-secret-once').classList.add('hidden');$('#api-credential-form').reset();$('#api-credential-form').elements.maxConcurrency.value=1;$('#api-credential-dialog').showModal();await renderApiCredentials()}
async function renderApiCredentials(){try{const credentials=(await request(`/api/instances/${selectedApi.instanceId}/api-credentials`)).credentials;$('#api-credential-list').innerHTML=credentials.length?credentials.map(x=>{const granted=x.grants.some(g=>g.definitionId===selectedApi.id);return `<div class="mcp-space-row"><span><strong>${esc(x.name)}</strong><small>${esc(x.keyPrefix)}… · 并发 ${x.maxConcurrency}</small></span><span class="pill ${x.enabled&&granted?'':'disabled'}">${!x.enabled?'已停用':granted?'已授权':'未授权'}</span><span class="row-actions"><button class="${granted?'secondary api-revoke':'primary api-grant'}" data-id="${x.id}" ${x.enabled?'':'disabled'}>${granted?'撤销':'授权'}</button><button class="api-toggle-credential" data-id="${x.id}" data-enabled="${x.enabled}" data-concurrency="${x.maxConcurrency}">${x.enabled?'停用':'启用'}</button></span></div>`}).join(''):'<div class="empty compact">尚未创建接口凭证。</div>';$$('.api-grant,.api-revoke').forEach(b=>b.onclick=()=>setApiGrant(b,!b.classList.contains('api-revoke')));$$('.api-toggle-credential').forEach(b=>b.onclick=()=>toggleApiCredential(b))}catch(e){$('#api-credential-list').innerHTML=`<div class="error">${esc(e.message)}</div>`}}
async function setApiGrant(button,enabled){await run(button,async()=>{await request(`/api/instances/${selectedApi.instanceId}/api-credentials/${button.dataset.id}/grants`,{method:'PUT',body:JSON.stringify({apiDefinitionId:selectedApi.id,enabled})});toast(enabled?'凭证已授权':'凭证授权已撤销');await renderApiCredentials()})}
async function toggleApiCredential(button){const enabled=button.dataset.enabled!=='true';if(!enabled&&!await confirmAction('停用这个接口凭证？','使用该 API Key 的外围系统将立即无法发起新调用。','停用凭证',true))return;await run(button,async()=>{await request(`/api/instances/${selectedApi.instanceId}/api-credentials/${button.dataset.id}`,{method:'PATCH',body:JSON.stringify({enabled,maxConcurrency:Number(button.dataset.concurrency)})});toast(enabled?'凭证已启用':'凭证已停用');await renderApiCredentials()})}
async function retireApi(button){const item=apiDefinitions.find(x=>x.id===button.dataset.id);if(!await confirmAction('下线这个接口？',`“${item.name}”下线后，现有 API Key 将不能再发起新调用，历史文档和运行记录仍会保留。`,'下线接口',true))return;await run(button,async()=>{await request(`/api/api-definitions/${item.id}/retire`,{method:'POST'});toast('接口已下线');await loadApiDefinitions()})}
async function openApiRuns(id){const item=apiDefinitions.find(x=>x.id===id);$('#api-runs-name').textContent=item?.name||'运行记录';$('#api-runs-list').innerHTML='<div class="loading">正在读取运行记录…</div>';$('#api-run-events').classList.add('hidden');$('#api-runs-dialog').showModal();try{const runs=(await request(`/api/api-definitions/${id}/runs`)).runs;$('#api-runs-list').innerHTML=runs.length?runs.map(x=>`<div class="mcp-space-row"><span><strong>${esc(x.status)}</strong><small>${new Date(x.queuedAt).toLocaleString()} · ${esc(x.credentialName||x.keyPrefix||'')}</small></span><span>${x.completedAt?new Date(x.completedAt).toLocaleTimeString():'执行中'}</span><button class="api-run-detail" data-id="${x.id}">事件</button></div>`).join(''):'<div class="empty compact">暂无运行记录。</div>';$$('.api-run-detail').forEach(b=>b.onclick=()=>openApiRunEvents(b.dataset.id))}catch(e){$('#api-runs-list').innerHTML=`<div class="error">${esc(e.message)}</div>`}}
async function openApiRunEvents(id){const root=$('#api-run-events');root.classList.remove('hidden');root.innerHTML='<div class="loading">正在读取事件…</div>';try{const events=(await request(`/api/api-runs/${id}/events`)).events;root.innerHTML=events.map(x=>`<div class="audit-item"><div><strong>${esc(x.eventType)}</strong><time>#${x.sequence} · ${new Date(x.createdAt).toLocaleTimeString()}</time></div><p>${esc(JSON.stringify(x.data))}</p></div>`).join('')||'<div class="empty compact">暂无事件。</div>'}catch(e){root.innerHTML=`<div class="error">${esc(e.message)}</div>`}}
let mcpFormRevision = 0;
function openMcpForm(id){mcpFormRevision++;const item=mcpServers.find(x=>x.id===id),f=$('#mcp-form');f.reset();f.dataset.id=id||'';delete f.dataset.saving;f.querySelector('button[type=submit]').disabled=false;$('#mcp-dialog-title').textContent=item?'编辑 MCP':'新增 MCP';$('#mcp-discovered').textContent='';if(item){f.elements.name.value=item.name;f.elements.serverName.value=item.serverName;f.elements.url.value=item.url;f.elements.description.value=item.description||'';f.elements.allowedTools.value=(item.allowedTools||[]).join('\n');f.elements.maxConcurrency.value=item.maxConcurrency||8;f.elements.requestsPerMinute.value=item.requestsPerMinute||120;f.elements.headers.value='';f.elements.headers.placeholder=item.hasHeaders?'已保存敏感请求头；留空则保持不变':'{"Authorization":"Bearer ..."}';f.elements.enabled.checked=item.enabled}else f.elements.enabled.checked=true;f.querySelector('.form-message').textContent='';$('#mcp-dialog').showModal()}
async function openMcpSpaces(id){const item=mcpServers.find(x=>x.id===id);$('#mcp-spaces-name').textContent=item?.name||'MCP';$('#mcp-space-list').innerHTML='<div class="loading">正在读取接入情况…</div>';$('#mcp-spaces-dialog').showModal();try{const r=await request(`/api/mcp-servers/${id}/spaces`);$('#mcp-space-list').innerHTML=r.spaces.length?r.spaces.map(x=>`<div class="mcp-space-row"><span><strong>${esc(x.name)}</strong><small>${esc(x.tenant)} · 核心 ${esc(x.version)}</small></span><span class="status ${esc(x.status)}">${esc(statusName[x.status]||x.status)}</span><time>${new Date(x.connectedAt).toLocaleString()}</time></div>`).join(''):'<div class="empty compact">尚未有空间接入。</div>'}catch(e){$('#mcp-space-list').innerHTML=`<div class="error">${esc(e.message)}</div>`}}
async function openSpaceMcp(id){await openSpace(id,'mcp')}
async function renderSpaceMcp(){const spaceId=selectedSpace.id;try{const current=(await request(`/api/instances/${spaceId}/mcp-bindings`)).bindings,ids=new Set(current.map(x=>x.id)),available=mcpServers.filter(x=>x.enabled||ids.has(x.id));if(selectedSpace?.id!==spaceId)return;$('#space-mcp-list').innerHTML=available.length?available.map(x=>`<div class="mcp-space-row"><span><strong>${esc(x.name)}</strong><small>${esc(x.serverName)} · ${esc(x.url)}</small></span><span class="pill ${ids.has(x.id)?'':'disabled'}">${ids.has(x.id)?'已接入':'未接入'}</span><button ${mcpCanManage?'':'disabled'} class="${ids.has(x.id)?'secondary disconnect-mcp':'primary connect-mcp'}" data-id="${x.id}">${ids.has(x.id)?'取消接入':'接入空间'}</button></div>`).join(''):'<div class="empty compact">暂无可接入的 MCP 服务。</div>';$$('.connect-mcp').forEach(b=>b.onclick=()=>changeSpaceMcp(b,true));$$('.disconnect-mcp').forEach(b=>b.onclick=()=>changeSpaceMcp(b,false))}catch(e){$('#space-mcp-list').innerHTML=`<div class="error">${esc(e.message)}</div>`}}
async function changeSpaceMcp(button,connect){button.disabled=true;button.textContent='应用中…';try{await request(`/api/instances/${selectedSpace.id}/mcp-bindings${connect?'':`/${button.dataset.id}`}`,{method:connect?'PUT':'DELETE',...(connect?{body:JSON.stringify({mcpServerId:button.dataset.id})}:{})});toast(connect?'MCP 已接入，空间已恢复':'MCP 已移除，空间已恢复');await Promise.all([loadMcpServers(),renderSpaceMcp(),loadInstances(),loadAdminInstances()])}catch(e){toast(e.message,'error');await renderSpaceMcp()}}
function auditInputDetails(entry){if(entry.action==='session_delete'){const d=entry.details||{},status={submitted:'已提交，结果待确认',succeeded:'删除成功',failed:'删除失败',unknown:'结果未确认'}[d.deletionStatus]||'结果未确认';return `<div class="audit-input"><small>会话：${esc(d.sessionId||'-')}<br>结果：${esc(status)}</small></div>`}if(entry.action!=='user_chat_input')return '';const d=entry.details||{},texts=Array.isArray(d.texts)?d.texts:[];return `<details class="audit-input"><summary>查看用户输入</summary><small>会话：${esc(d.sessionId||'-')} · 请求：${esc(d.requestId||'-')}</small><pre>${esc(texts.length?texts.join('\n\n'):'本次消息不含文字')}</pre></details>`}
async function loadAdminAudit(offset=0){adminAuditOffset=Math.max(offset,0);const filter=new URLSearchParams(new FormData($('#audit-filter')));filter.set('limit',adminAuditPageSize);filter.set('offset',adminAuditOffset);const r=await request(`/api/admin/audit-logs?${filter}`);adminAuditOffset=r.offset;$('#audit-table').innerHTML=r.logs.length?'<div class="row head"><span>时间</span><span>操作</span><span>目标</span></div>'+r.logs.map(x=>`<div class="row"><span>${new Date(x.createdAt).toLocaleString()}</span><span>${esc(x.actor||x.details?.userName||'已删除用户')} · ${esc(actionNames[x.action]||x.action)}</span><div>${esc(x.targetInstance||x.details?.spaceName||'')} ${esc(x.targetUser||x.details?.userName||'')}${auditInputDetails(x)}</div></div>`).join(''):'<div class="empty compact">暂无符合条件的审计记录。</div>';$('#admin-audit-page').textContent=`${Math.floor(adminAuditOffset/adminAuditPageSize)+1} / ${Math.max(Math.ceil(r.total/adminAuditPageSize),1)} 页 · 共 ${r.total} 条`;$('#admin-audit-prev').disabled=!adminAuditOffset;$('#admin-audit-next').disabled=adminAuditOffset+adminAuditPageSize>=r.total}
async function loadOverview(){if(me.role!=='platform_admin')return;const tenantFilter=$('#user-tenant-filter').value;overview=await request('/api/admin/overview?metadataOnly=true');const opts=overview.tenants.map(x=>`<option value="${x.id}">${esc(x.name)}</option>`).join('');$('#user-form select[name=tenantId]').innerHTML=opts;$('#instance-form select[name=tenantId]').innerHTML=opts;$('#user-tenant-filter').innerHTML='<option value="all">全部租户</option>'+opts;$('#user-tenant-filter').value=overview.tenants.some(x=>x.id===tenantFilter)?tenantFilter:'all';$('#dsh-version-select').innerHTML=(overview.versions||[]).filter(x=>x.enabled!==false).map(x=>`<option value="${esc(x.id)}">${esc(x.label||x.id)}</option>`).join('');$('#user-status-filter').options[1].value='true';$('#user-status-filter').options[2].value='false';summary('#identity-summary',[['用户总数',overview.summary.total,'平台身份'],['已启用',overview.summary.enabled,'可正常登录'],['租户数',overview.tenants.length,'组织边界'],['管理员',overview.summary.admins,'平台与租户管理员']]);await loadUsers();renderTenants()}
const moduleAdminLabels = {
  mcpAdmin: 'MCP 管理员',
  knowledgeAdmin: '知识管理员',
  apiAdmin: '接口管理员',
  appAdmin: '应用管理员',
}
function renderUsers() {
  const rows = overview.users.map(user => {
    const grants = Object.entries(moduleAdminLabels)
      .filter(([key]) => user[key])
      .map(([, label]) => `<small>${label}</small>`).join('')
    return `<div class="row user-row">
      <span><strong>${esc(user.displayName)}</strong><small>${esc(user.username)}</small></span>
      <span>${esc(user.tenantName || '-')}</span>
      <span><span class="pill">${esc(roleName(user.role))}</span>${grants}</span>
      <span class="pill ${user.enabled ? '' : 'disabled'}">${user.enabled ? '已启用' : '已停用'}</span>
      <span class="row-actions">
        <button class="user-audit" data-id="${user.id}">审计</button>
        ${user.role === 'platform_admin' ? '' : `<button class="user-edit" data-id="${user.id}">编辑</button><button class="user-password" data-id="${user.id}">初始化密码</button>`}
      </span>
    </div>`
  })
  $('#user-table').innerHTML = '<div class="row user-row head"><span>用户</span><span>所属租户</span><span>角色</span><span>状态</span><span>操作</span></div>' +
    (rows.join('') || '<div class="empty compact">没有符合条件的用户。</div>')
  bindUsers()
  renderPager('users', userPage, userPageSize, userTotal)
}
function renderTenants(){$('#tenant-table').innerHTML='<div class="row tenant-row head"><span>租户</span><span>编码</span><span>成员 / 空间</span><span>操作</span></div>'+overview.tenants.map(x=>`<div class="row tenant-row"><strong>${esc(x.name)}</strong><span>${esc(x.code)}</span><span>${x.memberCount||0} / ${x.spaceCount||0}</span><span class="row-actions"><button class="tenant-edit" data-id="${x.id}">管理</button></span></div>`).join('');$$('.tenant-edit').forEach(b=>b.onclick=()=>openTenant(b.dataset.id))}
function openTenant(id){const tenant=overview.tenants.find(x=>x.id===id),f=$('#edit-tenant-form');if(!tenant)return;f.dataset.id=id;f.elements.name.value=tenant.name;f.elements.code.value=tenant.code;f.elements.code.readOnly=tenant.code==='default';f.querySelector('.form-message').textContent='';$('#tenant-delete').disabled=tenant.code==='default';$('#edit-tenant-dialog').showModal()}
function openIdentityDelete(kind,item){identityDeleteTarget={kind,id:item.id,name:kind==='users'?item.username:item.name};$('#delete-identity-title').textContent=`删除${kind==='users'?'用户':'租户'}：${kind==='users'?item.displayName:item.name}`;$('#delete-identity-impact').textContent=kind==='users'?'用户将无法登录，现有登录会话和空间成员授权会撤销，该用户创建的接口凭证会停用。空间、PVC、历史审计和接口记录会保留。若仍为某个空间的负责人，需先移交负责人。用户名将保留，不能用于重新注册。':'租户将从管理和选择列表中移除，历史记录保留，租户编码不能重复使用。存在用户或空间时会拒绝删除；不会连带删除用户、空间或 PVC。';$('#delete-identity-label').textContent=`请输入完整${kind==='users'?'用户名':'租户名称'}：${identityDeleteTarget.name}`;$('#delete-identity-confirm').value='';$('#delete-identity-submit').disabled=true;$('#delete-identity-form .form-message').textContent='';$('#delete-identity-dialog').showModal()}

function sleepOptions(selected){return [['never','永不休眠'],[30,'空闲 30 分钟'],[60,'空闲 1 小时'],[120,'空闲 2 小时'],[240,'空闲 4 小时'],[480,'空闲 8 小时']].map(([v,l])=>`<option value="${v}" ${String(selected??'never')===String(v)?'selected':''}>${l}</option>`).join('')}
async function selectSpaceTab(name){
  const button=$(`#space-tab-${name}`);
  if(!button||button.disabled||button.classList.contains('hidden'))return;
  $$('.space-tab').forEach(b=>{const active=b.dataset.spaceTab===name;b.classList.toggle('active',active);b.setAttribute('aria-selected',String(active));b.tabIndex=active?0:-1});
  $$('#space-dialog .space-panel').forEach(p=>p.classList.toggle('hidden',p.id!==`space-panel-${name}`));
  if(name==='members')await Promise.all([loadMemberCandidates(),loadMembers()]);
  if(name==='models')await loadSpaceModels(selectedSpace);
  if(name==='network')await loadSpaceNetwork();
  if(name==='mcp'){
    $('#space-mcp-list').innerHTML='<div class="loading">正在读取空间配置…</div>';
    try{await loadMcpServers();await renderSpaceMcp()}catch(error){$('#space-mcp-list').textContent=error.message}
  }
}
async function openSpace(id,initialTab='settings',space){
  selectedSpace=space||[...adminInstances,...userInstances].find(x=>x.id===id);if(!selectedSpace)return;
  const admin=me.role==='platform_admin',deleting=selectedSpace.status==='deleting';
  clearTimeout(memberUserTimer);++memberUserSequence;memberUserPage=1;$('#member-user-search').value='';
  modelSpace=null;$('#space-dialog-name').textContent=selectedSpace.name;
  $$('.space-tab').forEach(b=>{b.classList.toggle('hidden',!admin&&b.dataset.spaceTab!=='mcp');b.disabled=deleting&&b.dataset.spaceTab!=='settings'});
  $('#space-settings-form').classList.toggle('hidden',deleting);
  $('#space-delete').disabled=['starting','provisioning','stopping'].includes(selectedSpace.status);
  $('#space-delete').textContent=deleting?'重试删除':'删除空间';
  const f=$('#space-settings-form');f.elements.name.value=selectedSpace.name;f.elements.idleTimeoutMinutes.innerHTML=sleepOptions(selectedSpace.idleTimeoutMinutes);$('#space-settings-message').textContent='';
  if(!$('#space-dialog').open)$('#space-dialog').showModal();
  await selectSpaceTab(deleting?'settings':admin?initialTab:'mcp');
}
$$('.space-tab').forEach(b=>{
  b.onclick=()=>void selectSpaceTab(b.dataset.spaceTab);
  b.onkeydown=e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const tabs=$$('.space-tab').filter(x=>!x.disabled&&!x.classList.contains('hidden')),i=tabs.indexOf(b),next=e.key==='Home'?0:e.key==='End'?tabs.length-1:(i+(e.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;tabs[next].focus();void selectSpaceTab(tabs[next].dataset.spaceTab)};
});

let memberUserPage=1,memberUserSequence=0,memberUserTimer;
async function loadMemberCandidates(){
  const spaceId=selectedSpace?.id,sequence=++memberUserSequence,select=$('#space-member-form select[name=userId]');
  select.disabled=true;select.innerHTML='<option value="">正在查询…</option>';
  $('#member-user-prev').disabled=true;$('#member-user-next').disabled=true;
  $('#space-member-form button[type=submit]').disabled=true;$('#member-user-message').textContent='';
  try{
    const params=new URLSearchParams({page:String(memberUserPage),pageSize:'20',q:$('#member-user-search').value.trim()});
    const r=await request(`/api/admin/instances/${spaceId}/member-candidates?${params}`);
    if(sequence!==memberUserSequence||selectedSpace?.id!==spaceId)return;
    memberUserPage=r.page;
    select.innerHTML='<option value="">请选择用户</option>'+r.users.map(x=>`<option value="${esc(x.id)}">${esc(x.displayName)}（${esc(x.username)}）</option>`).join('');
    select.disabled=!r.users.length;select.onchange?.();
    $('#space-member-form button[type=submit]').disabled=!r.users.length;
    $('#member-user-page').textContent=`共 ${r.total} 位用户 · 第 ${r.page} / ${Math.max(1,Math.ceil(r.total/20))} 页 · 每页 20 位`;
    $('#member-user-prev').disabled=r.page<=1;$('#member-user-next').disabled=r.page*20>=r.total;
    if(!r.users.length)$('#member-user-message').textContent='没有符合条件的同租户启用用户。';
  }catch(error){if(sequence!==memberUserSequence||selectedSpace?.id!==spaceId)return;select.innerHTML='<option value="">查询失败</option>';$('#member-user-message').textContent=error.message;$('#member-user-page').textContent='';}
}
$('#member-user-search').oninput=()=>{clearTimeout(memberUserTimer);++memberUserSequence;$('#member-user-prev').disabled=true;$('#member-user-next').disabled=true;$('#space-member-form select[name=userId]').disabled=true;$('#space-member-form button[type=submit]').disabled=true;memberUserTimer=setTimeout(()=>{memberUserPage=1;void loadMemberCandidates()},300)};
$('#member-user-prev').onclick=()=>{memberUserPage--;void loadMemberCandidates()};
$('#member-user-next').onclick=()=>{memberUserPage++;void loadMemberCandidates()};
async function loadMembers(){const spaceId=selectedSpace.id,r=await request(`/api/admin/instances/${spaceId}/members`);if(selectedSpace?.id!==spaceId)return;spaceMembers=r.members;$('#space-member-list').innerHTML=spaceMembers.length?spaceMembers.map(x=>`<div class="member-row"><span><strong>${esc(x.displayName)}</strong><small>${esc(x.username)}</small></span><span class="pill">${accessName[x.accessRole]}</span>${x.accessRole==='owner'?'<span></span>':`<button class="remove-member" data-id="${x.id}">移除</button>`}</div>`).join(''):'<div class="empty compact">尚未绑定成员。</div>';$$('#space-member-list .remove-member').forEach(b=>b.onclick=async()=>{if(await confirmAction('移除空间成员？','该用户将立即失去此空间的访问权限。','移除',true)){await request(`/api/admin/instances/${selectedSpace.id}/members/${b.dataset.id}`,{method:'DELETE'});await Promise.all([loadMembers(),loadAdminInstances()]);toast('成员已移除')}});const s=$('#space-member-form select[name=userId]'),sync=()=>{$('#space-member-form select[name=accessRole]').value=spaceMembers.find(x=>x.id===s.value)?.accessRole||'member'};s.onchange=sync;sync()}
function bindUsers(){$$('#user-table .user-audit').forEach(b=>b.onclick=()=>openAudit(b.dataset.id));$$('#user-table .user-edit').forEach(b=>b.onclick=()=>openEdit(b.dataset.id));$$('#user-table .user-password').forEach(b=>b.onclick=()=>resetPassword(b.dataset.id))}
function openEdit(id) {
  const user = overview.users.find(item => item.id === id)
  const form = $('#edit-user-form')
  const fields = form.elements
  form.dataset.id = id
  fields.displayName.value = user.displayName
  fields.role.value = user.role
  fields.tenantId.innerHTML = overview.tenants.map(tenant => `<option value="${tenant.id}">${esc(tenant.name)}</option>`).join('')
  fields.tenantId.value = user.tenantId
  fields.tenantId.onchange = () => { fields.appAdmin.checked = false }
  fields.enabled.checked = user.enabled
  for (const key of Object.keys(moduleAdminLabels)) fields[key].checked = user[key]
  $('#edit-user-name').textContent = user.username
  $('#edit-user-message').textContent = ''
  $('#edit-user-dialog').showModal()
}
async function openAudit(id,offset=0){auditUser=overview.users.find(x=>x.id===id);auditOffset=Math.max(offset,0);$('#audit-user-name').textContent=`${auditUser.displayName}（${auditUser.username}）`;if(!$('#user-audit-dialog').open)$('#user-audit-dialog').showModal();try{const r=await request(`/api/admin/users/${id}/audit-logs?limit=${pageSize}&offset=${auditOffset}`);$('#user-audit-table').innerHTML=r.logs.length?r.logs.map(x=>`<div class="audit-item"><div><strong>${esc(actionNames[x.action]||x.action)}</strong><time>${new Date(x.createdAt).toLocaleString()}</time></div><p>${esc(x.details?.path||[x.targetInstance,x.targetUser].filter(Boolean).join(' · ')||'-')}</p><small>操作人：${esc(x.actor||x.details?.userName||'已删除用户')}</small>${auditInputDetails(x)}</div>`).join(''):'<div class="empty compact">暂无审计记录。</div>';$('#audit-page').textContent=`${Math.floor(auditOffset/pageSize)+1} / ${Math.max(Math.ceil(r.total/pageSize),1)} 页 · 共 ${r.total} 条`;$('#audit-prev').disabled=!auditOffset;$('#audit-next').disabled=auditOffset+pageSize>=r.total}catch(e){$('#user-audit-table').innerHTML=`<div class="error">${esc(e.message)}</div>`}}
async function resetPassword(id){const u=overview.users.find(x=>x.id===id);if(!await confirmAction('初始化登录密码？',`${u.displayName}（${u.username}）的全部登录会话会立即失效。`,'初始化密码',true))return;try{const r=await request(`/api/admin/users/${id}/reset-password`,{method:'POST'});$('#password-user-name').textContent=u.displayName;$('#temporary-password').textContent=r.temporaryPassword;$('#copy-password').textContent='复制密码';$('#password-dialog').showModal()}catch(e){toast(e.message,'error')}}
async function submitForm(form,path,dialog){const m=form.querySelector('.form-message'),b=form.querySelector('button[type=submit]');m.textContent='';b.disabled=true;try{await request(path,{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(form)))});form.reset();dialog?.close();toast('操作成功');await Promise.all([loadOverview(),loadInstances(),loadAdminInstances()])}catch(e){m.textContent=e.message}finally{b.disabled=false}}
function tab(name){$$('.tab').forEach(x=>x.classList.toggle('active',x.dataset.tab===name));$$('.tab-body').forEach(x=>x.classList.toggle('hidden',x.id!==`${name}-tab`))}
function openCreateSpace(){navigate('users');tab('allocate')}
const loadLightApps=initLightApps({root:$('#light-apps-view'),request,esc,toast,confirmAction});
const loadKnowledge=initKnowledge({request,currentUser:()=>me,esc,toast});
let usagePage=1,usageSequence=0,usageData=null,usageApplied=null,usageDrill=null;
const usageForm=$('#usage-filter');
const usageResult={success:'成功',error:'失败',cancelled:'已取消'};
const usageGroupName={subject:'归属对象',app:'应用',api:'接口',user:'操作人',space:'空间',model:'模型',tenant:'租户',detail:'调用明细'};
function resetUsageDates(days=30){const today=new Date(),date=d=>d.toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});usageForm.elements.from.value=date(new Date(+today-(days-1)*86400000));usageForm.elements.to.value=date(today);for(const key of ['from','to'])usageForm.elements[key].max=date(today);$$('.usage-presets button').forEach(b=>b.classList.toggle('active',Number(b.dataset.days)===days))}
resetUsageDates();
function usageParams(){const p=new URLSearchParams(new FormData(usageForm));p.set('page',usagePage);p.set('pageSize',$('#usage-page-size').value);p.set('from',p.get('from')+'T00:00:00+08:00');p.set('to',p.get('to')+'T23:59:59.999+08:00');return p}
function syncUsageTabs(){const group=usageForm.elements.group.value;$$('#usage-tabs button').forEach(b=>{const active=b.dataset.group===group;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active))});$('#usage-table-caption').textContent=group==='detail'?'每一轮实际模型调用':'按'+usageGroupName[group]+'汇总 · 点击查看明细';$('#usage-drill-context').classList.toggle('hidden',!usageDrill);$('#usage-drill-context span').textContent=usageDrill?'当前对象：'+usageDrill.name:''}
function metric(label,icon,value,unit,body,footer){return `<article class="usage-metric"><div class="usage-metric-label"><span class="usage-metric-icon" aria-hidden="true">${icon}</span>${label}</div><div class="usage-metric-value"><strong>${value}</strong><span>${unit}</span></div><div class="usage-metric-body">${body}</div><div class="usage-metric-footer">${footer}</div></article>`}
function usageSparkline(rows,key,color='#2563eb'){
 const values=rows.map(r=>r[key]==null?null:Number(r[key]));if(values.filter(v=>v!==null).length<2)return '<div class="usage-sparkline-empty">'+(rows.length?'累计数据，趋势样本不足':'暂无调用趋势')+'</div>';
 const max=Math.max(1,...values.filter(v=>v!==null));let path='',pen=false;
 values.forEach((value,i)=>{if(value===null){pen=false;return}const x=i/Math.max(1,values.length-1)*200,y=32-value/max*26;path+=(pen?' L':' M')+x+','+y;pen=true});
 return `<svg class="usage-sparkline" viewBox="0 0 200 36" preserveAspectRatio="none" aria-hidden="true"><path d="${path}" stroke="${color}" stroke-width="1.7" fill="none" vector-effect="non-scaling-stroke"/></svg>`;
}
function renderUsageMetrics(s,trend=[]){
 const warning=$('#usage-unattributed');
 warning.classList.toggle('hidden',!s.unattributedCalls);
 warning.querySelector('span').textContent=`未归属 ${usageNumber(s.unattributedCalls)} 次 · ${s.unattributedTokens==null?'Token 数量未知':'已知 '+usageNumber(s.unattributedTokens)+' Token'}`;
 warning.querySelector('button').hidden=usageApplied.get('subject')==='unattributed:other' && usageApplied.get('group')==='detail';
 const success=s.calls-s.errors-s.cancelled,failureRate=s.calls?(s.errors/s.calls*100).toFixed(2)+'%':'—';
 const input=s.inputTokens==null?null:BigInt(s.inputTokens),output=s.outputTokens==null?null:BigInt(s.outputTokens),known=input!==null&&output!==null&&input+output>0n;
 const inputShare=known?Number(input*10000n/(input+output))/100:0;
 const bars=known?`<div class="usage-meter" aria-label="已知输入输出占比"><span style="width:${inputShare}%"></span><span style="width:${100-inputShare}%"></span></div>`:'<div class="usage-sparkline-empty">尚无已知 Token 用量</div>';
 $('#usage-summary').innerHTML=metric('总调用次数','↗',usageNumber(s.calls),'次',usageSparkline(trend,'calls'),`<span>成功 <b>${usageNumber(success)}</b></span><span>失败 <b>${usageNumber(s.errors)}</b></span><span class="usage-danger">失败率 ${failureRate}</span>`)
 +metric('已知总 Token','◈',usageCompact(s.totalTokens),'Tokens',bars,`<span>● 输入 <b>${usageCompact(s.inputTokens)}</b></span><span>● 输出 <b>${usageCompact(s.outputTokens)}</b></span>`)
 +metric('缓存命中率','▤',usageCacheRate(s)||'—','',`<div class="usage-split"><span>读取 <b>${usageCompact(s.cacheReadTokens)}</b></span><span>写入 <b>${usageCompact(s.cacheWriteTokens)}</b></span></div>`,`<span>命中读取 / 全部输入</span>`)
 +metric('调用耗时','◷',usageNumber(s.avgDurationMs),'ms 平均',`<div class="usage-latency-percentiles"><span>P50: ${usageNumber(s.p50DurationMs)} ms</span><span>P95: ${usageNumber(s.p95DurationMs)} ms</span></div>`+usageSparkline(trend,'avgDurationMs','#00759f'),`<span>P99 <b>${usageNumber(s.p99DurationMs)} ms</b></span>`);
}
function usageIdentity(name,sub,id=''){return `<div class="usage-identity"><span class="usage-avatar" aria-hidden="true">${esc((name||'?').slice(0,2).toUpperCase())}</span><div><strong>${esc(name)}</strong>${sub?'<small>'+esc(sub)+'</small>':''}${id?'<small class="usage-id">'+esc(id)+'</small>':''}</div></div>`}
const usageReasons = {
  knowledge_user:'知识库操作',direct_app:'应用直调',dispatch:'平台任务',prompt_audit:'请求审计',legacy_actor:'旧版上报',system:'系统任务',
  identity_conflict:'身份冲突',invalid_actor:'用户校验失败',unmatched_api:'未匹配接口任务',missing_actor:'请求身份缺失',
  missing_audit:'未匹配审计',no_origin:'缺少触发来源',ambiguous:'多个触发来源',missing_request:'无请求编号',session_mismatch:'会话不匹配'
}
function usageDetailIdentity(row) {
  const owner = row.usageLabel || row.userName || '未归属'
  const actor = row.appId || row.apiId ? row.userName || '无个人身份' : ''
  const action = {'knowledge-search':'知识库检索','knowledge-probe':'知识模型检测',compaction:'上下文压缩'}[row.source]
  const reason = usageReasons[row.attributionReason] || (!row.attributionReason && owner==='未归属'?'历史记录无归属依据':'')
  const info = [actor,row.libraryName,row.appId && row.apiName,action!==owner && action,reason,row.spaceName,row.tenantName].filter(Boolean)
  return usageIdentity(owner, info.join(' · '))
}
function renderUsageTable(r,p){
 const group=p.get('group'),detail=group==='detail';
 const headers=detail?['归属 / 操作人 / 空间','模型 / 提供方','调用时间 / 会话','输入 Token','输出 Token','总 Token','缓存读 / 写','耗时','结果']:['统计对象','调用次数','输入 Token','输出 Token','总 Token','缓存读 / 写','平均耗时','成功率','操作'];
 const numeric=detail?[3,4,5,6,7]:[1,2,3,4,5,6];
 $('#usage-head').innerHTML='<tr>'+headers.map((h,i)=>`<th scope="col" class="${numeric.includes(i)?'usage-numeric':''}">${h}</th>`).join('')+'</tr>';
 $('#usage-body').innerHTML=r.rows.length?r.rows.map((row,index)=>{
  const cells=detail?[usageDetailIdentity(row),`<span class="usage-model-name">${esc(row.model)}</span><small>${esc(row.provider)}</small>`,`${esc(new Date(row.occurredAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}))}<small class="usage-id">${esc(row.sessionId||'未关联会话')}</small>${row.requestId?'<small class="usage-id">请求 '+esc(row.requestId)+'</small>':''}`,usageNumber(row.inputTokens),usageNumber(row.outputTokens),usageNumber(row.totalTokens),`${usageNumber(row.cacheReadTokens)} / ${usageNumber(row.cacheWriteTokens)}`,`${usageNumber(row.durationMs)} ms`,`<span class="usage-status ${row.result}">${usageResult[row.result]}</span>`]:[usageIdentity(row.name,usageGroupName[group]+'汇总',row.id),usageNumber(row.calls),usageNumber(row.inputTokens),usageNumber(row.outputTokens),usageNumber(row.totalTokens),`${usageNumber(row.cacheReadTokens)} / ${usageNumber(row.cacheWriteTokens)}`,`${usageNumber(row.avgDurationMs)} ms`,`<span class="usage-status ${(row.calls-row.errors-row.cancelled)/row.calls<.95?'unknown':''}">${((row.calls-row.errors-row.cancelled)/row.calls*100).toFixed(1)}%</span>`,`<button type="button" class="usage-drill" data-row="${index}">${group==='space'?'查看使用人':'查看明细'} ↗</button>`];
  return '<tr>'+cells.map((c,i)=>`<td data-label="${headers[i]}" class="${i===0?'usage-object-cell ':''}${detail&&i===1?'usage-model-cell ':''}${numeric.includes(i)?'usage-numeric ':''}${i===(detail?5:4)?'usage-token-total ':''}${!detail&&i===headers.length-1?'usage-action-cell':''}">${c}</td>`).join('')+'</tr>'
 }).join(''):`<tr><td colspan="${headers.length}" class="usage-empty-cell"><div class="usage-empty-icon" aria-hidden="true">▥</div><strong>暂无用量记录</strong><p>调整筛选范围，或完成一次模型调用后刷新。历史调用不会自动补录。</p></td></tr>`;
 $$('.usage-drill').forEach(b=>b.onclick=()=>{const row=r.rows[Number(b.dataset.row)];if(group==='model'){const at=row.id.indexOf('/');usageForm.elements.provider.value=row.id.slice(0,at);usageForm.elements.model.value=row.id.slice(at+1)}else usageForm.elements[{user:'userId',subject:'subject',app:'appId',api:'apiId',space:'spaceId',tenant:'tenantId'}[group]].value=row.id;usageDrill={name:row.name};usageForm.elements.group.value=group==='space'?'user':'detail';usagePage=1;void loadUsage()});
 $('#usage-total').textContent=`共 ${usageNumber(r.total)} 条记录`;$('#usage-page').textContent=`第 ${r.page} / ${Math.max(1,Math.ceil(r.total/r.pageSize))} 页`;
 $('#usage-prev').disabled=r.page<=1;$('#usage-next').disabled=r.page*r.pageSize>=r.total;
}
async function loadUsage(){
 if(me?.role!=='platform_admin')return;const seq=++usageSequence,p=usageParams();syncUsageTabs();usageData=null;
 $('#usage-message').classList.remove('is-error');$('#usage-message').textContent='正在查询…';$('#usage-export').disabled=true;$('#usage-prev').disabled=true;$('#usage-next').disabled=true;$('#usage-view').setAttribute('aria-busy','true');
 try{
  const r=await request('/api/admin/usage?'+p);if(seq!==usageSequence)return;usagePage=r.page;usageData=r;usageApplied=p;
  const selected=p.get('provider')||'',providers=[...new Set([...(r.providers||[]),...(selected?[selected]:[])])];
  usageForm.elements.provider.innerHTML='<option value="">全部提供方</option>'+providers.map(value=>`<option value="${esc(value)}">${esc(value)}</option>`).join('');usageForm.elements.provider.value=selected;
  renderUsageMetrics(r.summary,r.trend||[]);renderUsageTable(r,p);$('#usage-export').disabled=!r.rows.length;
  $('#usage-message').textContent=`统计范围 ${new Date(r.from).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})} — ${new Date(r.to).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})} · 北京时间 · ${usageNumber(r.summary.calls)} 次调用`;
 }catch(error){if(seq!==usageSequence)return;$('#usage-message').textContent=error.message;$('#usage-message').classList.add('is-error');$('#usage-unattributed').classList.add('hidden');$('#usage-summary').innerHTML='';$('#usage-body').innerHTML='';$('#usage-total').textContent='查询失败';$('#usage-page').textContent='—'}finally{if(seq===usageSequence)$('#usage-view').setAttribute('aria-busy','false')}
}
$('#usage-unattributed button').onclick=()=>{
 usageForm.elements.subject.value='unattributed:other';
 usageForm.elements.group.value='detail';
 usageDrill={name:'未归属'};usagePage=1;void loadUsage();
};
usageForm.onsubmit=e=>{e.preventDefault();usagePage=1;void loadUsage()};
usageForm.onreset=()=>setTimeout(()=>{resetUsageDates();usageForm.elements.subject.value='';usageDrill=null;usagePage=1;void loadUsage()},0);
$$('.usage-presets button').forEach(b=>b.onclick=()=>{resetUsageDates(Number(b.dataset.days));usagePage=1;void loadUsage()});
for(const key of ['from','to'])usageForm.elements[key].onchange=()=>$$('.usage-presets button').forEach(b=>b.classList.remove('active'));
$$('#usage-tabs button').forEach(b=>b.onclick=()=>{usageForm.elements.group.value=b.dataset.group;usagePage=1;void loadUsage()});
$('#usage-filter-toggle').onclick=()=>{const expanded=$('#usage-filter-toggle').getAttribute('aria-expanded')==='true';$('#usage-filter-toggle').setAttribute('aria-expanded',String(!expanded));$('#usage-advanced').classList.toggle('hidden',expanded)};
$('#usage-clear-drill').onclick=()=>{for(const key of ['subject','appId','apiId','userId','spaceId','tenantId','provider','model'])usageForm.elements[key].value='';usageDrill=null;usagePage=1;void loadUsage()};
usageForm.elements.group.onchange=()=>{usagePage=1;void loadUsage()};
$('#usage-page-size').onchange=()=>{usagePage=1;void loadUsage()};$('#usage-refresh').onclick=()=>void loadUsage();$('#usage-prev').onclick=()=>{usagePage--;void loadUsage()};$('#usage-next').onclick=()=>{usagePage++;void loadUsage()};
$('#usage-export').onclick=()=>{
 if(!usageData?.rows.length)return;const detail=usageApplied.get('group')==='detail';
 const columns=detail?[['occurredAt','调用时间'],['usageLabel','归属对象'],['userName','实际操作人'],['userId','操作人 ID'],['appName','应用'],['appId','应用 ID'],['apiName','接口'],['apiId','接口 ID'],['libraryName','知识库'],['libraryId','知识库 ID'],['source','来源'],['attributionReason','归属依据'],['requestId','请求 ID'],['spaceName','空间'],['spaceId','空间 ID'],['tenantName','租户'],['tenantId','租户 ID'],['sessionId','会话'],['provider','提供方'],['model','模型'],['inputTokens','输入 Token'],['outputTokens','输出 Token'],['totalTokens','总 Token'],['cacheReadTokens','缓存读取'],['cacheWriteTokens','缓存写入'],['durationMs','耗时 ms'],['quality','用量质量'],['result','结果']]:[['name','统计对象'],['id','对象 ID'],['calls','调用次数'],['inputTokens','输入 Token'],['outputTokens','输出 Token'],['totalTokens','总 Token'],['cacheReadTokens','缓存读取'],['cacheWriteTokens','缓存写入'],['avgDurationMs','平均耗时 ms'],['errors','失败次数'],['cancelled','取消次数']];
 const rows=usageData.rows.map(r=>({...r,usageLabel:r.usageLabel||r.userName||'未归属',attributionReason:usageReasons[r.attributionReason]||r.attributionReason,result:usageResult[r.result]})),url=URL.createObjectURL(new Blob([usageCsv(rows,columns)],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download=`用量统计-${usageGroupName[usageApplied.get('group')]}-第${usageData.page}页.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};

async function navigate(view,scope,appId){clearTimeout(poll);$$('.nav').forEach(x=>x.classList.toggle('active',x.dataset.view===view));$$('.view').forEach(x=>x.classList.toggle('hidden',x.id!==`${view}-view`));$('#breadcrumb-page').textContent=({'light-apps':'应用',knowledge:'知识库',instances:'我的工作空间','instance-admin':'空间管理',users:'用户与租户',models:'模型管理',usage:'用量统计',mcp:'MCP 管理','api-management':'接口管理',audit:'审计与合规'})[view];document.body.classList.remove('nav-open');document.body.classList.toggle('usage-active',view==='usage');if(view==='light-apps')await loadLightApps(scope,appId).catch(error=>toast(error.message,'error'));if(view==='knowledge')await loadKnowledge();if(view==='instances')await loadInstances();if(view==='instance-admin')await Promise.all([loadOverview(),loadAdminInstances()]);if(view==='users')await loadOverview();if(view==='models')await loadModelProviders();if(view==='mcp')await loadMcpServers();if(view==='api-management')await loadApiDefinitions();if(view==='usage')await loadUsage();if(view==='audit')await loadAdminAudit(0)}
$('#change-password-form').onsubmit=async e=>{
 e.preventDefault();const f=e.target,b=f.querySelector('button[type=submit]'),m=$('#change-password-error'),input=Object.fromEntries(new FormData(f));m.textContent='';
 if(!strongPassword(input.newPassword)){m.textContent=passwordRule;return}
 if(input.newPassword!==input.confirmPassword){m.textContent='两次输入的新密码不一致';return}
 b.disabled=true;try{await request('/api/change-password',{method:'POST',body:JSON.stringify(input)});f.reset();me=null;showLogin();$('#login-form').reset();$('#login-error').textContent='密码修改成功，请使用新密码重新登录。'}catch(error){m.textContent=error.message}finally{b.disabled=false}
};
$('#change-password-logout').onclick=async()=>{await request('/api/logout',{method:'POST'});$('#change-password-form').reset();me=null;showLogin()};
$('#login-form').onsubmit=async e=>{e.preventDefault();$('#login-error').textContent='';try{const r=await request('/api/login',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.target)))});me=r.user;showApp()}catch(x){$('#login-error').textContent=x.message}}
$('#license-form').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button[type=submit]');$('#license-error').textContent='';b.disabled=true;try{const r=await request('/api/license/activate',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.target)))});e.target.elements.token.value='';showLicensedLogin(r.license)}catch(x){$('#license-error').textContent=x.message}finally{b.disabled=false}}
$('#logout').onclick=async()=>{await request('/api/logout',{method:'POST'});const r=await request('/api/license/status');showLicensedLogin(r.license)};$('#refresh').onclick=loadInstances;$('#admin-refresh').onclick=loadAdminInstances;$('#top-refresh').onclick=()=>navigate($('.nav.active')?.dataset.view||'instances',$('.nav.active')?.dataset.focus);$('#mobile-menu').onclick=()=>document.body.classList.toggle('nav-open')
$('#quick-create-user').onclick=()=>$('#create-user-dialog').showModal();$('#quick-create-tenant').onclick=()=>$('#create-tenant-dialog').showModal();$('#quick-create-space').onclick=openCreateSpace
$('#user-form').onsubmit=e=>{e.preventDefault();submitForm(e.target,'/api/admin/users',$('#create-user-dialog'))};$('#tenant-form').onsubmit=e=>{e.preventDefault();submitForm(e.target,'/api/admin/tenants',$('#create-tenant-dialog'))};$('#instance-form').onsubmit=e=>{e.preventDefault();submitForm(e.target,'/api/admin/instances')}
$('#space-settings-form').onsubmit=async e=>{e.preventDefault();const f=e.target,b=f.querySelector('button[type=submit]');b.disabled=true;try{selectedSpace=(await request(`/api/admin/instances/${selectedSpace.id}`,{method:'PATCH',body:JSON.stringify(Object.fromEntries(new FormData(f)))})).instance;await loadAdminInstances();$('#space-dialog-name').textContent=selectedSpace.name;$('#space-settings-message').textContent='设置已保存并立即生效';toast('空间设置已保存')}catch(x){toast(x.message,'error')}finally{b.disabled=false}}
$('#space-member-form').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button[type=submit]')||e.target.querySelector('button');if(b)b.disabled=true;try{await request(`/api/admin/instances/${selectedSpace.id}/members`,{method:'PUT',body:JSON.stringify(Object.fromEntries(new FormData(e.target)))});await Promise.all([loadMembers(),loadAdminInstances(),loadInstances()]);toast('成员权限已更新')}catch(x){toast(x.message,'error')}finally{if(b)b.disabled=false}}
$('#edit-user-form').onsubmit = async event => {
  event.preventDefault()
  const form = event.target
  const submit = form.querySelector('button[type=submit]')
  submit.disabled = true
  try {
    const body = Object.fromEntries(new FormData(form))
    body.enabled = form.elements.enabled.checked
    for (const key of Object.keys(moduleAdminLabels)) body[key] = form.elements[key].checked
    await request(`/api/admin/users/${form.dataset.id}`, { method: 'PATCH', body: JSON.stringify(body) })
    $('#edit-user-dialog').close()
    await loadOverview()
    toast('用户信息已更新')
  } catch (error) {
    $('#edit-user-message').textContent = error.message
  } finally {
    submit.disabled = false
  }
}
async function watchMcpSave(syncId, name) {
  for (let attempt = 0; attempt < 60; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 2000))
    try {
      const sync = await request(`/api/mcp-sync/${syncId}`)
      if (sync.status === 'pending') continue
      if (sync.status === 'error') {
        toast(`${name} 配置已保存，部分空间同步失败：${sync.failedSpaces.join('、') || '请稍后重试同步'}`, 'error')
      } else {
        toast(`${name} 同步完成${sync.pendingSpaces ? '，休眠空间将在下次启动时应用' : ''}`)
      }
      return
    } catch {
      toast(`${name} 配置已保存，暂时无法查询同步结果`, 'error')
      return
    }
  }
  toast(`${name} 配置已保存，同步仍在进行，请稍后检查空间`)
}
$('#mcp-form').onsubmit = async event => {
  event.preventDefault()
  const form = event.target
  if (form.dataset.saving) return
  const revision = mcpFormRevision
  const button = form.querySelector('button[type=submit]')
  const id = form.dataset.id
  const body = Object.fromEntries(new FormData(form))
  const name = body.name
  body.enabled = form.elements.enabled.checked
  if (id && !body.headers.trim()) delete body.headers
  form.dataset.saving = 'true'
  button.disabled = true
  form.querySelector('.form-message').textContent = '正在保存…'
  try {
    const result = await request(id ? `/api/mcp-servers/${id}` : '/api/mcp-servers', {
      method: id ? 'PATCH' : 'POST', body: JSON.stringify(body),
    })
    if (revision === mcpFormRevision) $('#mcp-dialog').close()
    toast(`${name} 已保存${result.syncId ? '，正在后台同步空间' : ''}`)
    if (result.syncId) void watchMcpSave(result.syncId, name)
    try { await loadMcpServers() }
    catch { toast(`${name} 已保存，列表刷新失败，请点击刷新`, 'error') }
  } catch (error) {
    if (revision === mcpFormRevision) form.querySelector('.form-message').textContent = error.message
    else toast(`${name} 保存失败：${error.message}`, 'error')
  } finally {
    if (revision === mcpFormRevision) {
      delete form.dataset.saving
      button.disabled = false
    }
  }
}
$('#api-form').elements.instanceId.onchange=syncApiOwners
$('#api-ai-generate').onclick=generateApiSuggestion
$('#api-form').onsubmit=async e=>{e.preventDefault();const f=e.target,b=f.querySelector('button[type=submit]'),id=f.dataset.id;b.disabled=true;f.querySelector('.form-message').textContent='';try{const body=Object.fromEntries(new FormData(f));await request(id?`/api/api-definitions/${id}`:'/api/api-definitions',{method:id?'PATCH':'POST',body:JSON.stringify(body)});$('#api-dialog').close();await loadApiDefinitions();toast(id?'接口草稿已更新':'接口草稿已创建')}catch(x){f.querySelector('.form-message').textContent=x.message}finally{b.disabled=false}}
$('#api-credential-form').onsubmit=async e=>{e.preventDefault();const f=e.target,b=f.querySelector('button[type=submit]');b.disabled=true;try{const created=await request(`/api/instances/${selectedApi.instanceId}/api-credentials`,{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(f)))});await request(`/api/instances/${selectedApi.instanceId}/api-credentials/${created.credential.id}/grants`,{method:'PUT',body:JSON.stringify({apiDefinitionId:selectedApi.id,enabled:true})});$('#api-secret-once code').textContent=created.secret;$('#api-secret-once').classList.remove('hidden');f.reset();f.elements.maxConcurrency.value=1;await renderApiCredentials();toast('凭证已创建并授权')}catch(x){toast(x.message,'error')}finally{b.disabled=false}}
$('#audit-filter').onsubmit=e=>{e.preventDefault();void loadAdminAudit(0)};$('#audit-filter').onreset=()=>setTimeout(()=>void loadAdminAudit(0),0);$$('[data-close-dialog]').forEach(b=>b.onclick=()=>b.closest('dialog').close());$('#audit-prev').onclick=()=>openAudit(auditUser.id,auditOffset-pageSize);$('#audit-next').onclick=()=>openAudit(auditUser.id,auditOffset+pageSize);$('#admin-audit-prev').onclick=()=>loadAdminAudit(adminAuditOffset-adminAuditPageSize);$('#admin-audit-next').onclick=()=>loadAdminAudit(adminAuditOffset+adminAuditPageSize);$('#admin-audit-page-size').onchange=e=>{adminAuditPageSize=Number(e.target.value);loadAdminAudit(0)};$('#audit-refresh').onclick=()=>loadAdminAudit(adminAuditOffset);$('#copy-password').onclick=async()=>{await navigator.clipboard.writeText($('#temporary-password').textContent);$('#copy-password').textContent='已复制'}
$$('.nav').forEach(b=>b.onclick=()=>navigate(b.dataset.view,b.dataset.focus));$$('.tab[data-tab]').forEach(b=>b.onclick=()=>tab(b.dataset.tab));$$('#instance-filters button, #admin-instance-filters button').forEach(b=>b.onclick=()=>{[...b.parentElement.children].forEach(x=>x.classList.remove('active'));b.classList.add('active');b.closest('.view').id==='instances-view'?renderInstances():(adminPage=1,loadAdminInstances())});$$('#mcp-filters button').forEach(b=>b.onclick=()=>{[...b.parentElement.children].forEach(x=>x.classList.remove('active'));b.classList.add('active');renderMcpServers()})
$$('#api-filters button').forEach(b=>b.onclick=()=>{[...b.parentElement.children].forEach(x=>x.classList.remove('active'));b.classList.add('active');renderApiDefinitions()})
$('#mcp-create').onclick=()=>openMcpForm();$('#mcp-refresh').onclick=loadMcpServers;$('#api-create').onclick=()=>openApiForm();$('#api-refresh').onclick=loadApiDefinitions;$('#api-doc-markdown').onclick=()=>showApiDoc('markdown');$('#api-doc-openapi').onclick=()=>showApiDoc('openapi');$('#api-copy-doc').onclick=async()=>{const content=$('#api-doc-content');await navigator.clipboard.writeText(content.dataset[content.dataset.current]||'');toast('文档已复制')};$('#instance-search').oninput=renderInstances;$('#admin-instance-search').oninput=()=>{adminPage=1;adminSequence++;clearTimeout(searchTimer);searchTimer=setTimeout(loadAdminInstances,250)};$('#mcp-search').oninput=renderMcpServers;$('#api-search').oninput=renderApiDefinitions;$('#user-search').oninput=()=>{userPage=1;userSequence++;clearTimeout(searchTimer);searchTimer=setTimeout(loadUsers,250)};$$('#user-tenant-filter,#user-role-filter,#user-status-filter').forEach(el=>el.onchange=()=>{userPage=1;loadUsers()})
$('#admin-instance-prev').onclick=()=>{adminPage=Math.max(1,adminPage-1);loadAdminInstances()};$('#admin-instance-next').onclick=()=>{adminPage++;loadAdminInstances()};$('#admin-instance-page-size').onchange=e=>{adminPageSize=Number(e.target.value);adminPage=1;loadAdminInstances()};$('#users-prev').onclick=()=>{userPage=Math.max(1,userPage-1);loadUsers()};$('#users-next').onclick=()=>{userPage++;loadUsers()};$('#users-page-size').onchange=e=>{userPageSize=Number(e.target.value);userPage=1;loadUsers()};
$('#delete-space-confirm').oninput=e=>{$('#delete-space-submit').disabled=e.target.value!==deleteTarget?.name};
$('#delete-space-form').onsubmit=async e=>{e.preventDefault();if(!deleteTarget||$('#delete-space-confirm').value!==deleteTarget.name)return;const b=$('#delete-space-submit');b.disabled=true;$('#delete-space-message').textContent='正在删除空间运行资源，请稍候…';try{await request(`/api/admin/instances/${deleteTarget.id}`,{method:'DELETE',body:JSON.stringify({confirmName:deleteTarget.name,deleteData:false})});$('#delete-space-dialog').close();toast('空间已删除，PVC 数据已保留');await Promise.all([loadAdminInstances(),loadInstances(),loadMcpServers()])}catch(error){$('#delete-space-message').textContent=error.message;await loadAdminInstances()}finally{b.disabled=false}};
try{const license=(await request('/api/license/status')).license;if(!license.valid)showLicense(license);else{try{me=(await request('/api/me')).user;showApp()}catch{showLicensedLogin(license)}}}catch(e){showLicense({message:e.message})}

$('#space-delete').onclick=()=>{const id=selectedSpace?.id;$('#space-dialog').close();openDeleteSpace(id)};
$('#user-delete').onclick=()=>{const item=overview.users.find(x=>x.id===$('#edit-user-form').dataset.id);if(!item)return;$('#edit-user-dialog').close();openIdentityDelete('users',item)};
$('#tenant-delete').onclick=()=>{const item=overview.tenants.find(x=>x.id===$('#edit-tenant-form').dataset.id);if(!item)return;$('#edit-tenant-dialog').close();openIdentityDelete('tenants',item)};
$('#delete-identity-confirm').oninput=()=>{$('#delete-identity-submit').disabled=$('#delete-identity-confirm').value!==identityDeleteTarget?.name};
$('#delete-identity-form').onsubmit=async e=>{e.preventDefault();const target=identityDeleteTarget,b=$('#delete-identity-submit'),m=e.target.querySelector('.form-message');if(!target||$('#delete-identity-confirm').value!==target.name)return;b.disabled=true;m.textContent='正在删除…';try{await request(`/api/admin/${target.kind}/${target.id}`,{method:'DELETE',body:JSON.stringify({confirmName:target.name})});$('#delete-identity-dialog').close();toast('已删除，历史审计记录保留');await Promise.all([loadOverview(),loadAdminInstances(),loadInstances()])}catch(error){m.textContent=error.message}finally{b.disabled=false}};
$('#edit-tenant-form').onsubmit=async e=>{e.preventDefault();const f=e.target,b=f.querySelector('button[type=submit]'),m=f.querySelector('.form-message');b.disabled=true;m.textContent='';try{await request(`/api/admin/tenants/${f.dataset.id}`,{method:'PATCH',body:JSON.stringify(Object.fromEntries(new FormData(f)))});$('#edit-tenant-dialog').close();await Promise.all([loadOverview(),loadAdminInstances(),loadInstances()]);toast('租户信息已更新')}catch(error){m.textContent=error.message}finally{b.disabled=false}};

let modelProviders=[],modelSpace,modelSpaceConfig,modelDeleteTarget
const modelSyncName={unmanaged:'尚未由平台管理',pending:'待同步（容器就绪后自动同步）',synced:'已同步',error:'同步失败，请检查空间镜像、状态与凭证后重试'}
async function loadModelProviders(){if(me.role!=='platform_admin')return;try{modelProviders=(await request('/api/admin/model-providers')).providers;renderModelProviders()}catch(error){toast(error.message,'error')}}
function renderModelProviders(){const q=$('#model-search').value.trim().toLowerCase(),items=modelProviders.filter(p=>!q||`${p.name} ${p.code} ${p.config.models.map(m=>m.id).join(' ')}`.toLowerCase().includes(q));summary('#model-summary',[['提供方',modelProviders.length,'平台登记'],['已启用',modelProviders.filter(p=>p.enabled).length,'可供空间接入'],['模型',modelProviders.reduce((n,p)=>n+p.config.models.length,0),'已登记目录'],['空间接入',modelProviders.reduce((n,p)=>n+p.spaceCount,0),'绑定关系']]);$('#model-table').innerHTML='<div class="row model-row head"><span>提供方 / 模型</span><span>协议 / 基础地址</span><span>接入 / 状态</span><span>操作</span></div>'+(items.length?items.map(p=>`<div class="row model-row"><span><strong>${esc(p.name)}</strong><small>guanyin-${esc(p.code)}</small><small>${p.config.models.map(m=>esc(m.id)).join(' · ')}</small></span><span>${esc(p.config.api)}<small>${esc(p.config.baseURL)}</small></span><span>${p.spaceCount} 个空间<small>${p.enabled?'已启用':'已停用'} · 密钥不回显</small></span><span class="row-actions"><button class="model-edit" data-id="${p.id}">编辑</button><button class="model-spaces" data-id="${p.id}">接入情况</button><button class="model-delete danger" data-id="${p.id}">删除</button></span></div>`).join(''):'<div class="empty compact">尚未登记模型提供方。</div>');$$('.model-edit').forEach(b=>b.onclick=()=>openModelProvider(b.dataset.id));$$('.model-spaces').forEach(b=>b.onclick=()=>openModelSpaces(b.dataset.id));$$('.model-delete').forEach(b=>b.onclick=()=>openDeleteModel(b.dataset.id))}
function openModelProvider(id){if(me.role!=='platform_admin')return;const p=modelProviders.find(p=>p.id===id),f=$('#model-provider-form');f.reset();f.dataset.id=p?.id||'';$('#model-provider-title').textContent=p?'编辑模型提供方':'新增模型提供方';f.elements.code.readOnly=Boolean(p);f.elements.apiKey.required=false;f.elements.apiKey.value='';f.elements.authMode.value=p?.config.authMode||(p?'api-key':'none');f.elements.tolerateMissingFinishReason.checked=p?.config.compat?.supportsFinishReason===false||(p?.config.authMode==='none'&&p?.config.compat?.supportsFinishReason===undefined)||!p;for(const field of ['name','code'])f.elements[field].value=p?.[field]||'';for(const field of ['api','baseURL','streamIdleTimeoutMs'])f.elements[field].value=p?.config[field]??({api:'openai-completions',baseURL:'',streamIdleTimeoutMs:600000}[field]);f.elements.requestModel.value=p?.config.models?.length===1?p.config.models[0].id:'';f.elements.models.value=JSON.stringify(p?.config.models?.map(({id,name,...options})=>({...options,...(p.config.models.length>1?{id,name}:name!==p.name?{name}:{})}))||[{contextWindow:200000,reasoningEfforts:{off:'high',low:'low',medium:'medium',high:'high'}}],null,2);f.elements.compat.value=JSON.stringify(p?.config.compat||{supportsReasoningEffort:true},null,2);f.elements.enabled.checked=p?.enabled??true;f.querySelector('.form-message').textContent='';delete f.querySelector('.form-message').dataset.state;updateProviderAuth();$('#model-provider-dialog').showModal()}
function updateProviderAuth(){const f=$('#model-provider-form'),key=f.elements.apiKey,none=f.elements.authMode.value==='none';key.disabled=none;key.placeholder=none?'无需认证时不填写密钥':'编辑留空保留已保存的密钥'}
$('#model-provider-form').elements.authMode.onchange=updateProviderAuth;
$('#model-provider-form').onsubmit=async e=>{e.preventDefault();const f=e.target,b=f.querySelector('button[type=submit]'),m=f.querySelector('.form-message');b.disabled=true;m.textContent='正在保存并同步已接入空间…';try{const value=Object.fromEntries(new FormData(f));value.enabled=f.elements.enabled.checked;value.tolerateMissingFinishReason=f.elements.tolerateMissingFinishReason.checked;value.streamIdleTimeoutMs=Number(value.streamIdleTimeoutMs);value.authMode=(value.apiKey||'').trim()?'api-key':value.authMode;const r=await request('/api/admin/model-providers'+(f.dataset.id?'/'+f.dataset.id:''),{method:f.dataset.id?'PATCH':'POST',body:JSON.stringify(value)});f.elements.apiKey.value='';$('#model-provider-dialog').close();await loadModelProviders();toast(r.sync.some(s=>s.status==='error')?'已保存，部分空间同步失败，可在空间模型管理中重试':r.sync.some(s=>s.status==='pending')?'已保存，部分空间容器未就绪，尚未同步':'提供方已保存')}catch(error){m.textContent=error.message}finally{b.disabled=false}}
async function openModelSpaces(id){const p=modelProviders.find(p=>p.id===id);$('#model-spaces-name').textContent=p?.name||'模型接入情况';$('#model-spaces-list').innerHTML='<div class="loading">正在读取…</div>';$('#model-spaces-dialog').showModal();try{const {spaces}=await request(`/api/admin/model-providers/${id}/spaces`);$('#model-spaces-list').innerHTML=spaces.length?spaces.map(s=>`<div class="mcp-space-row"><span><strong>${esc(s.name)}</strong><small>${esc(modelSyncName[s.syncStatus]||s.syncStatus)}</small></span><span>${esc(statusName[s.status]||s.status)}</span><button class="model-open-space" data-id="${s.id}" data-name="${esc(s.name)}">管理模型</button></div>`).join(''):'<div class="empty compact">尚未接入空间。请在“空间管理 → 管理 → 空间模型”中选择此提供方。</div>';$$('.model-open-space').forEach(b=>b.onclick=()=>{$('#model-spaces-dialog').close();openSpaceModels({id:b.dataset.id,name:b.dataset.name})})}catch(error){$('#model-spaces-list').textContent=error.message}}
async function openSpaceModels(space){
  try{
    let full=[...adminInstances,...userInstances].find(x=>x.id===space.id);
    // Provider access lists can link to a space outside the current admin page.
    for(let page=1;!full;page++){
      const r=await request('/api/admin/instances?'+new URLSearchParams({page:String(page),pageSize:'100',q:space.name||''}));
      full=r.instances.find(x=>x.id===space.id);if(page*100>=r.total)break;
    }
    if(!full)throw new Error('空间不存在或已移除');
    await openSpace(space.id,'models',full);
  }catch(error){toast(error.message,'error')}
}
async function loadSpaceModels(space){if(me.role!=='platform_admin')return;modelSpace=space;$('#space-model-providers').innerHTML='<div class="loading">正在读取模型配置…</div>';$('#space-models-form .form-message').textContent='';$('#space-models-form button[type=submit]').disabled=true;$('#space-model-retry').disabled=true;try{const r=await request(`/api/admin/instances/${space.id}/models`);if(selectedSpace?.id!==space.id||modelSpace?.id!==space.id)return;modelProviders=r.providers;modelSpaceConfig=r.config;$('#space-model-providers').innerHTML=r.providers.length?r.providers.map(p=>`<label class="model-binding"><input type="checkbox" value="${p.id}" ${r.config.providerIds.includes(p.id)?'checked':''} ${!p.enabled&&!r.config.providerIds.includes(p.id)?'disabled':''}><span><strong>${esc(p.name)}</strong><small>${esc(p.config.models.map(m=>m.name||m.id).join(' · '))}${p.enabled?'':' · 已停用，可取消接入'}</small></span></label>`).join(''):'<div class="empty compact">请先在模型管理中新增提供方。</div>';$$('#space-model-providers input').forEach(el=>el.onchange=()=>renderDefaultModel());renderDefaultModel(r.config.defaultProviderId&&r.config.defaultModel?JSON.stringify([r.config.defaultProviderId,r.config.defaultModel]):'');renderModelSync();$('#space-models-form button[type=submit]').disabled=false;$('#space-model-retry').disabled=!r.config.revision}catch(error){$('#space-model-providers').textContent=error.message}}
function renderDefaultModel(selected=$('#space-default-model').value){const ids=$$('#space-model-providers input:checked').map(el=>el.value);$('#space-default-model').innerHTML='<option value="">不指定平台默认模型</option>'+modelProviders.filter(p=>p.enabled&&ids.includes(p.id)).flatMap(p=>p.config.models.map(m=>`<option value="${esc(JSON.stringify([p.id,m.id]))}">${esc(p.name)} / ${esc(m.name||m.id)}</option>`)).join('');$('#space-default-model').value=[...$('#space-default-model').options].some(o=>o.value===selected)?selected:''}
function modelSyncFeedback(status){return {synced:'模型已同步到 DSH。',pending:'配置已保存，容器尚未就绪，实际尚未同步；容器就绪后将自动同步。',error:'配置已保存，同步失败；后台会自动重试，也可检查空间状态、DSH 镜像与凭证后手动同步。',unmanaged:'尚未配置平台模型，无需同步。'}[status]||'同步状态未确认，请刷新后重试。'}
function renderModelSync(){$('#space-model-sync-status').textContent=modelSyncName[modelSpaceConfig.syncStatus]||modelSpaceConfig.syncStatus}
$('#space-models-form').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button[type=submit]'),m=e.target.querySelector('.form-message');b.disabled=true;$('#space-model-retry').disabled=true;m.textContent='正在保存并同步…';const chosen=$('#space-default-model').value,selection=chosen?JSON.parse(chosen):[];try{const r=await request(`/api/admin/instances/${modelSpace.id}/models`,{method:'PUT',body:JSON.stringify({providerIds:$$('#space-model-providers input:checked').map(el=>el.value),defaultProviderId:selection[0]||null,defaultModel:selection[1]||null,revision:modelSpaceConfig.revision})});modelSpaceConfig=r.config;renderModelSync();m.textContent=modelSyncFeedback(r.sync.status);toast(r.sync.status==='synced'?'模型已同步到空间':'配置已保存，详见同步状态')}catch(error){m.textContent=error.message}finally{b.disabled=false;$('#space-model-retry').disabled=false}}
$('#space-model-retry').onclick=async()=>{const b=$('#space-model-retry'),m=$('#space-models-form .form-message');b.disabled=true;m.textContent='正在同步…';try{const r=await request(`/api/admin/instances/${modelSpace.id}/models/sync`,{method:'POST'});modelSpaceConfig=r.config;renderModelSync();m.textContent=modelSyncFeedback(r.sync.status)}catch(error){$('#space-models-form .form-message').textContent=error.message}finally{b.disabled=false}}

$('#models-refresh').onclick=loadModelProviders;$('#model-create').onclick=()=>openModelProvider();$('#model-search').oninput=renderModelProviders;
function openDeleteModel(id){modelDeleteTarget=modelProviders.find(p=>p.id===id);if(!modelDeleteTarget)return;$('#delete-model-name').textContent=modelDeleteTarget.name;$('#delete-model-confirm').value='';$('#delete-model-submit').disabled=true;$('#delete-model-form .form-message').textContent='';$('#delete-model-dialog').showModal()}
$('#delete-model-confirm').oninput=e=>{$('#delete-model-submit').disabled=e.target.value!==modelDeleteTarget?.name};
$('#delete-model-form').onsubmit=async e=>{e.preventDefault();const target=modelDeleteTarget,b=$('#delete-model-submit');if(!target||$('#delete-model-confirm').value!==target.name)return;b.disabled=true;try{await request(`/api/admin/model-providers/${target.id}`,{method:'DELETE',body:JSON.stringify({confirmName:target.name})});$('#delete-model-dialog').close();await loadModelProviders();toast('模型提供方已删除')}catch(error){e.target.querySelector('.form-message').textContent=error.message}finally{b.disabled=false}};

$('#model-test-connection').onclick=async()=>{const f=$('#model-provider-form'),b=$('#model-test-connection'),save=f.querySelector('button[type=submit]'),m=f.querySelector('.form-message');if(!f.reportValidity())return;const value=Object.fromEntries(new FormData(f));value.enabled=f.elements.enabled.checked;value.tolerateMissingFinishReason=f.elements.tolerateMissingFinishReason.checked;value.providerId=f.dataset.id||undefined;value.streamIdleTimeoutMs=Number(value.streamIdleTimeoutMs);b.disabled=true;save.disabled=true;m.dataset.state='pending';m.textContent='正在测试连接（最多 30 秒）…';try{const r=await request('/api/admin/model-providers/test-connection',{method:'POST',body:JSON.stringify(value)});m.dataset.state=r.ok?'success':'error';m.textContent=`${r.ok?'✓':'✕'} ${r.message}（${r.elapsedMs} 毫秒）`}catch(error){m.dataset.state='error';m.textContent=error.message}finally{b.disabled=false;save.disabled=false}};

let modelStatusRefreshing=false;
setInterval(async()=>{
  const dialog=$('#space-dialog'),retry=$('#space-model-retry'),spaceId=modelSpace?.id;
  if(!dialog.open||$('#space-panel-models').classList.contains('hidden')||!spaceId||retry.disabled||modelStatusRefreshing)return;
  modelStatusRefreshing=true;
  try{
    const {config}=await request(`/api/admin/instances/${spaceId}/models`);
    if(dialog.open&&!retry.disabled&&modelSpace?.id===spaceId&&config.revision===modelSpaceConfig.revision){
      const changed=config.syncStatus!==modelSpaceConfig.syncStatus;
      modelSpaceConfig=config;renderModelSync();
      if(changed)$('#space-models-form .form-message').textContent=modelSyncFeedback(config.syncStatus);
    }
  }catch{}finally{modelStatusRefreshing=false}
},15_000);

$('#mcp-discover').onclick = async () => {
  const form = $('#mcp-form'), output = $('#mcp-discovered')
  const revision = mcpFormRevision
  output.textContent = '正在检测…'
  try {
    const result = await request('/api/mcp-servers/discover', {
      method: 'POST', body: JSON.stringify({
        id: form.dataset.id || undefined, url: form.elements.url.value, headers: form.elements.headers.value,
      }),
    })
    if (revision !== mcpFormRevision) return
    output.textContent = '可用工具：' + result.tools.map(tool => tool.name).join('、') +
      (result.hasMore ? '（还有更多工具）' : '') + '。白名单留空开放全部；填写后仅开放列出的工具。'
  } catch (error) {
    if (revision === mcpFormRevision) output.textContent = error.message
  }
}
let mcpCallsPage = 1
let mcpCallsRequest = 0
const mcpCallsTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
})

const mcpRequestLabels = new Map([
  ['initialize', '会话初始化'], ['notifications/initialized', '初始化完成通知'],
  ['notifications/cancelled', '取消通知'], ['tools/list', '获取工具列表'],
  ['tools/call', '工具调用'], ['ping', 'Ping'], ['server/discover', '协议发现'],
  ['event_get', '事件监听请求'], ['sse_listen', 'SSE 事件监听'], ['session_delete', '关闭会话'],
])

async function loadMcpCalls(page) {
  const requestId = ++mcpCallsRequest
  const previous = $('#mcp-calls-prev')
  const next = $('#mcp-calls-next')
  const refresh = $('#mcp-calls-refresh')
  const status = $('#mcp-calls-status')
  const rows = $('#mcp-calls-list')
  previous.disabled = next.disabled = refresh.disabled = true
  status.textContent = '正在读取…'
  rows.replaceChildren()
  $('#mcp-calls-page').textContent = ''
  try {
    const filter = $('#mcp-calls-filter').value
    const result = await request(`/api/mcp-calls?page=${page}&filter=${filter}`)
    if (requestId !== mcpCallsRequest) return
    mcpCallsPage = result.page
    const pageCount = Math.max(1, Math.ceil(result.total / result.pageSize))
    rows.innerHTML = result.calls.map(call => {
      const statusClass = call.status >= 200 && call.status < 300 ? 'success' : call.status >= 400 ? 'error' : 'neutral'
      const kind = mcpRequestLabels.get(call.request_kind) || '协议请求'
      const timing = call.request_kind === 'sse_listen'
        ? `连接持续 ${Number(call.duration_ms) / 1000} 秒<small>上游响应 ${esc(call.sse_open_ms)} ms</small>`
        : `${esc(call.duration_ms)} ms`
      return `<tr>
        <td><time datetime="${esc(call.created_at)}">${esc(mcpCallsTime.format(new Date(call.created_at)))}</time></td>
        <td>${esc(call.instanceName || '—')}</td>
        <td>${esc(call.serverName || '—')}</td>
        <td>${call.tool ? `<code>${esc(call.tool)}</code>` : esc(kind)}</td>
        <td><span class="mcp-call-code ${statusClass}">${esc(call.status)}</span></td>
        <td>${timing}</td>
      </tr>`
    }).join('')
    status.textContent = result.total ? `共 ${result.total} 条记录` : '最近 3 天没有符合条件的记录。'
    $('#mcp-calls-page').textContent = `第 ${mcpCallsPage} / ${pageCount} 页 · 每页 ${result.pageSize} 条`
    previous.disabled = mcpCallsPage <= 1
    next.disabled = mcpCallsPage >= pageCount
    rows.closest('.mcp-calls-table').scrollTop = 0
  } catch (error) {
    if (requestId === mcpCallsRequest) status.textContent = error.message
  } finally {
    if (requestId === mcpCallsRequest) refresh.disabled = false
  }
}

$('#mcp-calls-open').onclick = () => {
  $('#mcp-calls-dialog').showModal()
  void loadMcpCalls(1)
}
$('#mcp-calls-refresh').onclick = () => loadMcpCalls(1)
$('#mcp-calls-filter').onchange = () => loadMcpCalls(1)
$('#mcp-calls-prev').onclick = () => loadMcpCalls(mcpCallsPage - 1)
$('#mcp-calls-next').onclick = () => loadMcpCalls(mcpCallsPage + 1)


async function loadSpaceNetwork(){const f=$('#space-network-form');f.querySelector('.form-message').textContent='正在读取…';try{const r=await request(`/api/instances/${selectedSpace.id}/network-policy`);$('#space-network-isolation').textContent=(r.isolationStatus?.ready?'网络隔离：':'网络隔离尚未确认：')+(r.isolationStatus?.message||'请联系平台管理员确认部署状态');f.elements.allowedOrigins.value=r.allowedOrigins.join('\n');f.elements.allowedOrigins.disabled=!r.canManage;f.querySelector('button[type=submit]').disabled=!r.canManage;f.querySelector('.form-message').textContent=''}catch(e){f.querySelector('.form-message').textContent=e.message}}
$('#space-network-form').onsubmit=async e=>{e.preventDefault();const f=e.target,b=f.querySelector('button[type=submit]');b.disabled=true;try{const r=await request(`/api/instances/${selectedSpace.id}/network-policy`,{method:'PUT',body:JSON.stringify({allowedOrigins:f.elements.allowedOrigins.value})});f.elements.allowedOrigins.value=r.allowedOrigins.join('\n');f.querySelector('.form-message').textContent=r.restarting?'白名单已保存，空间正在重启。':'白名单已保存，下次启动空间时应用浏览器代理。'}catch(e){f.querySelector('.form-message').textContent=e.message}finally{b.disabled=false}}
