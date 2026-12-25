import {createServer, type Server} from 'node:http'
import {randomBytes,createHash} from 'node:crypto'
import type {Transport} from './sync.ts'

export const SCOPE='https://www.googleapis.com/auth/calendar.events.owned'
const TOKEN='https://oauth2.googleapis.com/token'
type Secrets={get(k:string):Promise<string|null>,set(k:string,v:string):Promise<void>,delete(k:string):Promise<void>}
type Grant={id:string,clientId:string,secret:string,refresh:string}
export async function json(url:string,options:RequestInit={}):Promise<any>{
  const r=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(12000)})
  if(!r.ok){const err=Object.assign(new Error('Google HTTP '+r.status),{status:r.status,retryMs:0})
    const retry=r.headers.get('retry-after');if(retry)err.retryMs=/^\d+$/.test(retry)?Number(retry)*1000:Math.max(0,Date.parse(retry)-Date.now())||0
    throw err}
  return r.status===204?{}:r.json()
}
const token=(params:Record<string,string>)=>json(TOKEN,{method:'POST',body:new URLSearchParams(params)})
export function api(id:string,getAccess:()=>Promise<string>):Transport {
  const base='https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(id)+'/events'
  const call=async(path:string,method='GET',body?:any,etag?:string)=>{
    const headers:Record<string,string>={Authorization:'Bearer '+await getAccess()}
    if(body)headers['Content-Type']='application/json'
    if(etag)headers['If-Match']=etag
    return json(base+path,{method,headers,body:body?JSON.stringify(body):undefined})
  }
  return {list:(sync,page)=>{const q=new URLSearchParams({maxResults:'250',showDeleted:'true',singleEvents:'false',
    fields:'accessRole,items(id,status,eventType,summary,start,end,recurrence,recurringEventId,etag,extendedProperties/private),nextPageToken,nextSyncToken'})
    if(sync)q.set('syncToken',sync);if(page)q.set('pageToken',page);return call('?'+q)},
    get:id=>call('/'+encodeURIComponent(id)+'?fields=id,status,eventType,summary,start,end,recurrence,recurringEventId,etag,extendedProperties/private'),
    add:b=>call('?sendUpdates=none','POST',b),
    patch:(id,b,etag)=>call('/'+encodeURIComponent(id)+'?sendUpdates=none','PATCH',b,etag),
    del:(id,etag)=>call('/'+encodeURIComponent(id)+'?sendUpdates=none','DELETE',undefined,etag)}
}
export function oauth(secrets:Secrets,bind:(id:string,grant:()=>Promise<void>)=>Promise<void>){
  const key='calendar.google.desktop.v1'
  let listener:Server|undefined,timer:ReturnType<typeof setTimeout>|undefined,gen=0,access='',expires=0,bound='',authError=''
  function close(){if(timer)clearTimeout(timer);timer=undefined;listener?.close();listener=undefined}
  async function prepare(i:any){
    if(!i||typeof i.id!=='string'||!/^\S+@\S+$/.test(i.id)||i.id.length>255||
       typeof i.clientId!=='string'||!i.clientId.endsWith('.apps.googleusercontent.com')||typeof i.secret!=='string')throw Error('invalid_desktop_client')
    close();const generation=++gen;authError=''
    const state=randomBytes(30).toString('base64url'),verifier=randomBytes(48).toString('base64url')
    let redirect='',claimed=false
    const server=createServer(async(req,res)=>{
      const finish=(status:number,text:string)=>{res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});res.end(text)}
      let u:URL
      try{u=new URL(req.url||'/',redirect)}catch{finish(400,'Invalid callback.');return}
      if(req.method!=='GET'||u.pathname!=='/callback'||u.searchParams.get('state')!==state||generation!==gen||claimed){finish(400,'Invalid callback.');return}
      claimed=true
      try{
        const code=u.searchParams.get('code')
        if(!code)throw Error('consent_denied')
        const ans=await token({client_id:i.clientId,client_secret:i.secret,redirect_uri:redirect,code,code_verifier:verifier,grant_type:'authorization_code'})
        if(!ans.refresh_token||!ans.access_token||String(ans.scope||'').split(' ').sort().join(' ')!==SCOPE)throw Error('unexpected_scope')
        const probe=await json('https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(i.id)+'/events?maxResults=1&fields=accessRole',{headers:{Authorization:'Bearer '+ans.access_token}})
        if(probe.accessRole!=='owner'||generation!==gen)throw Error('not_owner')
        await bind(i.id,async()=>{
          if(generation!==gen)throw Error('cancelled')
          await secrets.set(key,JSON.stringify({id:i.id,clientId:i.clientId,secret:i.secret,refresh:ans.refresh_token}))
          bound=i.id;access=ans.access_token;expires=Date.now()+Number(ans.expires_in)*1000
        })
        finish(200,'Orca Calendar connected. You can close this tab.')
      }catch{authError='OAuth incomplete';finish(400,'Orca Calendar not connected. Check consent, owner calendar ID and desktop client.')}
      finally{if(generation===gen)close()}
    })
    server.requestTimeout=15000;server.headersTimeout=10000
    await new Promise<void>((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',()=>ok())})
    listener=server;const addr=server.address();if(!addr||typeof addr==='string')throw Error('invalid_loopback')
    redirect='http://127.0.0.1:'+addr.port+'/callback'
    timer=setTimeout(()=>{if(generation===gen){gen++;close()}},180000);timer.unref()
    const q=new URLSearchParams({client_id:i.clientId,redirect_uri:redirect,response_type:'code',scope:SCOPE,state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',access_type:'offline',prompt:'consent'})
    return {url:'https://accounts.google.com/o/oauth2/v2/auth?'+q}
  }
  async function getAccess(id:string){
    if(bound===id&&access&&expires>Date.now()+60000)return access
    const raw=await secrets.get(key);if(!raw)throw Object.assign(Error('reconnect'),{status:401})
    const g:Grant=JSON.parse(raw);if(g.id!==id)throw Error('calendar_mismatch')
    let ans
    try{ans=await token({client_id:g.clientId,client_secret:g.secret,refresh_token:g.refresh,grant_type:'refresh_token'})}
    catch(e){if((e as any).status===400)throw Object.assign(Error('reauthorize'),{status:401});throw e}
    if(!ans.access_token||(ans.scope&&ans.scope!==SCOPE))throw Error('unexpected_scope')
    bound=id;access=ans.access_token;expires=Date.now()+Number(ans.expires_in)*1000;return access
  }
  return {prepare,transport:(id:string)=>api(id,()=>getAccess(id)),error:()=>authError,dispose:()=>{gen++;close()},
    disconnect:async()=>{gen++;close();access='';expires=0;bound='';authError='';await secrets.delete(key)}}
}
