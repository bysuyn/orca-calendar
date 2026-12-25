import { randomUUID } from 'node:crypto'

type RecordData = {uid:string,kind?:string,title:string,[k:string]:any}
export type State = {revision:number,records:RecordData[],sync?:{
  id:string,enabled:boolean,token?:string,last?:number,retryAt?:number,attempt?:number,error?:string,skipped?:number
}}
export type Transport = {list:(token?:string,page?:string)=>Promise<any>,get:(id:string)=>Promise<any>,
  add:(body:any)=>Promise<any>,patch:(id:string,body:any,etag:string)=>Promise<any>,del:(id:string,etag:string)=>Promise<any>}
const uuid=()=>randomUUID().replaceAll('-','')
const code=(e:any)=>Number(e.status)||0
const gone=(n:number)=>n===404||n===410
const dayMs=86400000
const issue=(r:RecordData,remote:any)=>{r.conflict={remote:remote||null,version:uuid()}}
const supported=(e:any)=>!!e?.id&&!!e.etag&&(!e.eventType||e.eventType==='default')&&!e.recurrence&&!e.recurringEventId&&
  !!(e.start?.date||e.start?.dateTime)&&!!(e.end?.date||e.end?.dateTime)
export function body(r:RecordData) {
  const start=r.start.day?r.start.value:new Date(r.start.value).toISOString()
  const end=new Date(Date.parse(start)+r.elapsed).toISOString()
  return {summary:r.title,start:r.start.day?{date:start}:{dateTime:start},end:r.start.day?{date:end.slice(0,10)}:{dateTime:end},
    extendedProperties:{private:{orcaOp:r.op,orcaCategory:r.category||'',orcaColor:r.color||'',orcaSubtitle:r.subtitle||'',orcaNotes:r.notes||''}}}
}
function project(e:any,uid:string):RecordData {
  const day=!!e.start.date, value=e.start.date||e.start.dateTime, end=e.end.date||e.end.dateTime
  const meta=e.extendedProperties?.private||{}
  return {uid,kind:'manual',source:'Google Calendar',title:e.summary||'(Untitled)',start:{day,value,zone:day?null:'UTC'},
    elapsed:Date.parse(end)-Date.parse(value),category:meta.orcaCategory||'',subtitle:meta.orcaSubtitle||'',notes:meta.orcaNotes||'',color:meta.orcaColor||'',
    plus:[],minus:[],rule:null,until:null,remoteId:e.id,etag:e.etag}
}
export function edit(s:State,i:any) {
  if(i?.revision!==s.revision)throw Error('数据已变化，请重新预览')
  const uid=i.uid||i.record?.uid
  if(typeof uid!=='string'||!uid)throw Error('invalid_record')
  const old=s.records.find(r=>r.kind==='manual'&&r.uid===uid)
  if(!['create','update','delete'].includes(i.action)||((i.action==='create')===!!old)||old?.deleted||old?.conflict)throw Error('invalid_operation')
  if(old?.remoteId&&!s.sync?.enabled)throw Error('reconnect_before_edit')
  if(i.action==='delete'){
    if(!old!.remoteId)s.records=s.records.filter(r=>r!==old)
    else {old!.deleted=true;old!.pending='delete';old!.op=uuid()}
  }else{
    const r=i.record
    if(typeof r.title!=='string'||!r.title.trim()||r.title.length>256||!r.start||typeof r.start.day!=='boolean'||
      !Number.isFinite(Date.parse(r.start.value))||!Number.isSafeInteger(r.elapsed)||r.elapsed<=0||
      (r.start.day&&(!/^\d{4}-\d{2}-\d{2}$/.test(r.start.value)||r.elapsed%dayMs)))throw Error('invalid_record')
    const clean={uid,title:r.title.trim(),kind:'manual',source:old?.source||'手动',start:r.start,elapsed:r.elapsed,category:String(r.category||'').slice(0,60),
      subtitle:String(r.subtitle||'').slice(0,120),notes:String(r.notes||'').slice(0,1000),color:/^#[a-f0-9]{6}$/i.test(r.color)?r.color.toLowerCase():'',plus:[],minus:[],rule:null,until:null}
    const item=Object.assign(old||{},clean) as RecordData
    if(!old)s.records.push(item)
    if(s.sync?.enabled){
      item.remoteId ||= uuid()
      item.pending=item.etag?'update':'create'
      // Keep a stable creation identity even if a first POST succeeded but its reply was lost.
      item.origin ||= uuid();item.op=uuid()
    }
  }
  s.revision++
}
function remove(s:State,r:RecordData){s.records=s.records.filter(x=>x!==r)}
function replace(s:State,r:RecordData,e:any) {
  if(!e||e.status==='cancelled'){remove(s,r);return}
  if(!supported(e)){throw Error('unsupported_remote')}
  s.records[s.records.indexOf(r)]=project(e,r.uid)
}
export function resolve(s:State,i:any){
  const r=s.records.find(x=>x.uid===i.uid&&x.conflict?.version===i.version)
  if(!r||!['local','remote'].includes(i.choice))throw Error('stale_conflict')
  const remote=r.conflict.remote
  if(i.choice==='remote'){if(remote&&!supported(remote))remove(s,r);else replace(s,r,remote)}
  else if(remote&&!supported(remote))throw Error('unsupported_remote')
  else if(remote&&r.pending==='create'&&remote.extendedProperties?.private?.orcaOrigin!==r.origin){
    // A foreign event owns this ID. A local resolution may create a fresh event, never overwrite the foreign one.
    delete r.conflict;r.remoteId=uuid();r.origin=uuid();r.op=uuid();s.sync!.token=undefined
  }
  else if(!remote&&r.deleted)remove(s,r)
  else {delete r.conflict;r.etag=remote?.etag||null
    if(!remote){r.remoteId=uuid();r.origin=uuid()}
    r.pending=r.deleted?'delete':remote?'update':'create';r.op=uuid()}
  s.revision++
}
export async function sync(s:State, api:Transport, save:()=>Promise<void>, force=false){
  const cfg=s.sync
  if(!cfg?.enabled||(!force&&(cfg.retryAt||0)>Date.now()))return {changed:false}
  const rev=s.revision
  try{
    for(const r of [...s.records]){
      if(!r.pending||r.conflict)continue
      const id=r.remoteId
      try{
        if(r.pending==='delete'){
          if(!r.etag){const current=await api.get(id)
            if(!r.origin||current.extendedProperties?.private?.orcaOrigin!==r.origin){issue(r,current);s.revision++;await save();continue}
            r.etag=current.etag}
          if(!r.etag)throw Error('missing_etag')
          await api.del(id,r.etag);remove(s,r)
        }else{
          const data=body(r)
          const props=data.extendedProperties.private as Record<string,string>;if(r.origin)props.orcaOrigin=r.origin
          if(r.pending==='update'&&!r.etag)throw Error('missing_etag')
          const out=r.pending==='create'?await api.add({...data,id}):await api.patch(id,data,r.etag)
          if(!out?.etag||out.id!==id)throw Error('invalid_response')
          r.etag=out.etag;delete r.pending;delete r.op
        }
      }catch(e){
        const n=code(e)
        if(r.pending==='delete'&&gone(n))remove(s,r)
        else if(n===409||n===412||gone(n)){
          let current=null
          try{current=await api.get(id)}catch(g){if(!gone(code(g)))throw g}
          const meta=current?.extendedProperties?.private
          if(current&&meta?.orcaOp===r.op&&r.pending!=='delete'){r.etag=current.etag;delete r.pending;delete r.op}
          else issue(r,current?.status==='cancelled'?null:current)
        }else throw e
      }
      s.revision++;await save()
    }
    // Never advance the cursor until all pages succeeded. Do not discard pending/local-only rows on 410.
    let token=cfg.token, page, final, items:any[]=[]
    for(;;){
      let v
      try{v=await api.list(token,page)}catch(e){if(code(e)===410&&token){token=undefined;page=undefined;items=[];continue}throw e}
      if(!Array.isArray(v.items)||v.accessRole&&v.accessRole!=='owner')throw Error('calendar_not_owned')
      items.push(...v.items);page=v.nextPageToken;final=v.nextSyncToken
      if(!page)break
    }
    if(!final)throw Error('missing_cursor')
    const seen=new Set<string>()
    let skipped=token?(cfg.skipped||0):0
    for(const e of items){
      seen.add(e.id);const r=s.records.find(x=>x.remoteId===e.id)
      if(!supported(e)&&e.status!=='cancelled'){
        skipped++;if(r){if(r.pending)issue(r,e);else remove(s,r);s.revision++}continue
      }
      if(r&&e.etag&&((r.etag===e.etag&&!r.conflict&&e.status!=='cancelled')||r.conflict?.remote?.etag===e.etag))continue
      if(r?.pending)issue(r,e.status==='cancelled'?null:e)
      else if(r)replace(s,r,e)
      else if(e.status!=='cancelled')s.records.push(project(e,'google:'+e.id))
      else continue
      s.revision++
    }
    if(!token)for(const r of [...s.records])if(r.remoteId&&!seen.has(r.remoteId)){
      if(r.pending){if(!r.conflict)issue(r,null)}else remove(s,r);s.revision++
    }
    Object.assign(cfg,{token:final,skipped,last:Date.now(),attempt:0,retryAt:0,error:''});await save()
  }catch(err){
    const n=code(err)
    cfg.attempt=Math.min((cfg.attempt||0)+1,10)
    cfg.error=n?'HTTP '+n:'offline / sync incomplete'
    cfg.retryAt=Date.now()+Math.max(Number((err as any).retryMs)||0,Math.min(3600000,1000*2**cfg.attempt))
    await save()
  }
  return {changed:rev!==s.revision}
}
