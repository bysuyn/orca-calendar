import test from 'node:test'
import assert from 'node:assert/strict'
import {edit,sync,resolve} from '../src/sync.ts'
import {oauth,api,SCOPE} from '../src/google.ts'
const err=n=>Object.assign(Error('fixture'),{status:n})
const create=()=>({revision:0,records:[],sync:{id:'test@example.invalid',enabled:true}})
const day=(uid,title)=>({uid,title,kind:'manual',start:{day:true,value:'2026-12-24',zone:null},elapsed:86400000,color:'#67ab91',subtitle:'合成',category:'分类'})
function fixture(){
  let counter=0;const db=new Map(),changes=[]
  const clone=structuredClone
  const put=e=>{const v=clone({...e,etag:'"v'+ ++counter+'"'});db.set(v.id,v);changes.push(v);return clone(v)}
  const get=id=>{if(!db.has(id))throw err(404);return clone(db.get(id))}
  const patch=(id,b,etag)=>{const old=get(id);if(old.etag!==etag)throw err(412);return put({...old,...b})}
  return {db,put,get,patch,add:b=>{if(db.has(b.id))throw err(409);return put(b)},
    del:(id,etag)=>{patch(id,{status:'cancelled'},etag);db.delete(id)},
    list:(cursor,page)=>{const arr=cursor?changes.slice(Number(cursor)):Array.from(db.values())
      const i=Number(page||0);return {accessRole:'owner',items:clone(arr.slice(i,i+1)),
        ...(i+1<arr.length?{nextPageToken:String(i+1)}:{nextSyncToken:String(changes.length)})}}}
}
const mut=(s,action,r)=>edit(s,{action,revision:s.revision,record:r,uid:r.uid})
const noop=async()=>{}
test('bidirectional CRUD, pages, typed dates and category metadata',async()=>{
  const s=create(),g=fixture(),r=day('a','local'),b=day('b','timed')
  b.start={day:false,zone:'UTC',value:'2026-12-24T18:30:00Z'};b.elapsed=3600000
  mut(s,'create',r);mut(s,'create',b);await sync(s,g,noop)
  const id=s.records[0].remoteId;assert.equal(g.db.size,2);assert.deepEqual(g.get(id).end,{date:'2026-12-25'})
  assert.equal(g.get(s.records[1].remoteId).end.dateTime,'2026-12-24T19:30:00.000Z')
  mut(s,'update',{...r,title:'edited'});await sync(s,g,noop);assert.equal(g.get(id).summary,'edited')
  const remote=g.put({...g.get(id),id:'external',summary:'from Google'});await sync(s,g,noop)
  assert.equal(s.records.filter(x=>x.remoteId==='external').length,1)
  assert.equal(s.records.find(x=>x.remoteId==='external').subtitle,'合成')
  const rev=g.patch('external',{summary:'remote edit'},remote.etag);await sync(s,g,noop)
  assert.equal(s.records.find(x=>x.remoteId==='external').title,'remote edit')
  g.del('external',rev.etag);await sync(s,g,noop);assert.ok(!s.records.some(x=>x.remoteId==='external'))
  mut(s,'delete',r);await sync(s,g,noop);assert.ok(!g.db.has(id)&&!s.records.some(x=>x.uid==='a'))
})
test('lost insert/patch response, durable retry and duplicate prevention',async()=>{
  let s=create();const g=fixture(),r=day('a','once')
  mut(s,'create',r)
  await sync(s,{...g,add:b=>{g.add(b);throw err(503)}},noop)
  assert.equal(s.records[0].pending,'create');assert.ok(s.sync.retryAt>Date.now())
  s=structuredClone(s);await sync(s,g,noop,true)
  assert.equal(g.db.size,1);assert.ok(!s.records[0].pending);assert.ok(!s.records[0].conflict)
  mut(s,'update',{...r,title:'patch'});await sync(s,{...g,patch:(...args)=>{g.patch(...args);throw err(503)}},noop)
  await sync(s,g,noop,true);assert.ok(!s.records[0].conflict);assert.equal(g.get(s.records[0].remoteId).summary,'patch')
})
test('412 simultaneous edits, explicit resolution and remote delete versus local edit',async()=>{
  const s=create(),g=fixture(),r=day('a','start');mut(s,'create',r);await sync(s,g,noop)
  const id=s.records[0].remoteId
  mut(s,'update',{...r,title:'local edit'});g.patch(id,{summary:'other edit'},g.get(id).etag)
  await sync(s,g,noop);assert.equal(g.get(id).summary,'other edit');assert.equal(s.records[0].title,'local edit')
  resolve(s,{uid:'a',version:s.records[0].conflict.version,choice:'remote'});assert.equal(s.records[0].title,'other edit')
  mut(s,'update',{...r,title:'keep local'});g.del(id,g.get(id).etag)
  await sync(s,g,noop);resolve(s,{uid:'a',version:s.records[0].conflict.version,choice:'local'});await sync(s,g,noop)
  assert.equal(g.db.size,1);assert.notEqual(s.records[0].remoteId,id);assert.equal(g.get(s.records[0].remoteId).summary,'keep local')
})
test('410 complete resync; incomplete pages retain cursor; offline originals excluded',async()=>{
  const s=create(),g=fixture();s.sync.enabled=false;mut(s,'create',day('private','local only'));s.sync.enabled=true
  mut(s,'create',day('public','synced'));await sync(s,g,noop)
  const id=s.records[1].remoteId;g.db.delete(id)
  const token=s.sync.token
  await sync(s,{...g,list:(c,p)=>{if(c)throw err(410);if(!p)return {items:[],nextPageToken:'p'};throw err(503)}},noop)
  assert.equal(s.sync.token,token);assert.equal(s.records.length,2)
  await sync(s,{...g,list:(c,p)=>{if(c)throw err(410);return g.list(c,p)}},noop,true)
  assert.deepEqual(s.records.map(x=>x.uid),['private'])
})
test('official REST adapter: conditions, Google-only URL, no notification, cursor paging',async()=>{
  const prev=globalThis.fetch,seen=[]
  globalThis.fetch=async(u,o)=>{seen.push([new URL(u),o]);return new Response('{}',{status:200})}
  try{const v=api('fixture@example.invalid',async()=>'SYNTHETIC');await v.list('cursor','page');await v.add({id:'abc'});await v.patch('abc',{summary:'edited'},'"etag"');await v.del('abc','"etag2"')
    assert.ok(seen.every(([u,o])=>u.hostname==='www.googleapis.com'&&o.headers.Authorization==='Bearer SYNTHETIC'))
    assert.equal(seen[0][0].searchParams.get('syncToken'),'cursor');assert.equal(seen[0][0].searchParams.get('pageToken'),'page')
    assert.equal(seen[2][1].headers['If-Match'],'"etag"');assert.equal(seen[3][1].headers['If-Match'],'"etag2"')
  }finally{globalThis.fetch=prev}
})
test('foreign Google ID collision cannot overwrite an unrelated event',async()=>{
  const s=create(),g=fixture(),r=day('local','never overwrite');mut(s,'create',r)
  const id=s.records[0].remoteId
  g.put({id,summary:'foreign',start:{date:'2026-12-24'},end:{date:'2026-12-25'}})
  await sync(s,g,noop);assert.ok(s.records[0].conflict)
  resolve(s,{uid:'local',version:s.records[0].conflict.version,choice:'local'})
  await sync(s,g,noop);assert.equal(g.db.size,2);assert.equal(g.get(id).summary,'foreign')
})
test('sparse Google cancellation containing only status and id removes its mirror',async()=>{
  const s=create(),g=fixture();mut(s,'create',day('local','event'));await sync(s,g,noop)
  const id=s.records[0].remoteId
  await sync(s,{...g,list:async()=>({items:[{id,status:'cancelled'}],nextSyncToken:'new'})},noop)
  assert.equal(s.records.length,0)
})
test('OAuth loopback + PKCE consent gate with synthetic responses only',async()=>{
  const prev=globalThis.fetch, db=new Map(),network=[];let bound=false
  const auth=oauth({get:async k=>db.get(k),set:async(k,v)=>db.set(k,v),delete:async k=>db.delete(k)},async(_,fn)=>{await fn();bound=true})
  try{
    const req={id:'fixture@example.invalid',clientId:'fixture.apps.googleusercontent.com',secret:'SYNTHETIC'}
    const q=new URL((await auth.prepare(req)).url).searchParams
    assert.equal(q.get('scope'),SCOPE);assert.equal(q.get('code_challenge_method'),'S256')
    const callback=new URL(q.get('redirect_uri'));assert.equal(callback.hostname,'127.0.0.1')
    callback.searchParams.set('code','fixture');callback.searchParams.set('state','wrong')
    assert.equal((await prev(callback)).status,400);assert.equal(db.size,0)
    globalThis.fetch=async(url,opt)=>{network.push(String(url))
      if(String(url).includes('oauth2.googleapis.com')){assert.ok(opt.body.get('code_verifier'));return Response.json({scope:SCOPE,access_token:'fake',refresh_token:'fake',expires_in:3600})}
      return Response.json({accessRole:'owner'})}
    callback.searchParams.set('state',q.get('state'));assert.equal((await prev(callback)).status,200)
    assert.ok(bound);assert.equal(db.size,1);assert.equal(network.length,2)
    await auth.disconnect();assert.equal(db.size,0)
  }finally{auth.dispose();globalThis.fetch=prev}
})
