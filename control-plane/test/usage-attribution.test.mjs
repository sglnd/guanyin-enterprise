import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, dirname} from 'node:path'
import {installUsage, actorPath} from '../../deploy/dsh-0.2.1/enterprise-plugin/lib/usage.js'
import {usageEvent} from '../usage.mjs'

test('DSH rc.3 keeps a task through compactions and retries, not into the next task', async () => {
  const oldHome=process.env.DSH_HOME, home=await mkdtemp(join(tmpdir(),'usage-turn-'))
  process.env.DSH_HOME=home
  const hooks={}, sessionId='fixture', agent={session:{id:sessionId}}, a=randomUUID(), b=randomUUID()
  const msg=(kind,rpcId)=>({source:{kind,rpcId}})
  const step=(signal,turn,messages)=>hooks['agent/pre-step']({agent,signal,turn,messages},()=>true)
  let dispose
  try {
    await mkdir(dirname(actorPath(sessionId,'a')),{recursive:true})
    for (const [rpcId,userId] of [['a',a],['b',b],['task',null]]) {
      await writeFile(actorPath(sessionId,rpcId),JSON.stringify({userId,source:userId?'web':'api'}))
    }
    installUsage({on:(event,fn)=>{hooks[event]=fn},effect:fn=>{dispose=fn()}})
    async function* stream(){ yield {type:'usage',usage:{totalTokens:6,outputTokens:1}}; yield {type:'finish'} }
    const emit=async(model,signal,messages=[],purpose)=>{
      for await(const _ of hooks['llm/stream']({provider:'test',model,sessionId,signal,messages,purpose},stream)){}
    }
    const first=new AbortController().signal,second=new AbortController().signal
    await emit('historyOnly',second,[msg('user','a')])
    step(first,1,[msg('user','a')])
    await emit('summary',first,[msg('user','a')],'compaction')
    step(first,1,[])
    await emit('resume',first,[msg('compact-checkpoint')])
    await emit('retry',first,[])
    await emit('title',first,[],'session-title')
    step(second,2,[msg('user','b')])
    await emit('next',second,[msg('user','a')])
    await emit('overlap',first)
    step(second,3,[])
    await emit('blank',second,[msg('user','b')])
    step(second,4,[msg('user','missing')])
    await emit('noFile',second)
    step(second,5,[msg('user','a'),msg('user','b')])
    await emit('multiple',second)
    for(const kind of ['schedule','webhook','team-message','agent-message']){
      step(second,6,[msg(kind)])
      await emit(kind,second,[msg('user','a')])
    }
    step(second,7,[msg('user','task')])
    step(second,7,[msg('runtime-context')])
    await emit('app',second,[msg('compact-checkpoint')])
    const dir=join(home,'guanyin-usage/pending'),events={}
    for(const file of await readdir(dir)){
      const e=usageEvent(JSON.parse(await readFile(join(dir,file))))
      events[e.model]=e
    }
    for(const name of ['summary','resume','retry','overlap']){
      assert.equal(events[name].userId,a)
      assert.equal(events[name].requestId,'a')
    }
    assert.equal(events.summary.source,'compaction')
    assert.equal(events.historyOnly.userId,null)
    assert.equal(events.historyOnly.reason,'no_origin')
    assert.equal(events.next.userId,b)
    assert.equal(events.blank.reason,'no_origin')
    assert.equal(events.multiple.reason,'ambiguous')
    assert.equal(events.noFile.requestId,'missing')
    assert.equal(events.noFile.reason,'missing_actor')
    assert.equal(events.app.source,'api')
    assert.equal(events.app.requestId,'task')
    assert.equal(events.title.userId,null)
    for(const kind of ['schedule','webhook','team-message','agent-message']){
      assert.equal(events[kind].userId,null)
      assert.equal(events[kind].source,kind==='agent-message'?'subagent':kind)
    }
  } finally {
    dispose?.()
    if(oldHome===undefined)delete process.env.DSH_HOME
    else process.env.DSH_HOME=oldHome
    await rm(home,{recursive:true,force:true})
  }
})
