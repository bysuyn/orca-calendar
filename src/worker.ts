// The plugin's own worker (execution: trusted-worker). Orca starts it on the panel's first
// plugin.request and transpiles this file when it loads: no build step. The calendar events live in
// a plain JSON file that the plugin's owner maintains by hand, so every request re-reads it and
// nothing is cached; a missing or broken file answers an empty list instead of failing.
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { CalendarCategory, CalendarEvent } from './protocol'
import { edit, resolve, sync, type State } from './sync.ts'
import { oauth } from './google.ts'

/**
 * Resolves the local JSON events file path.
 * Priority: `ORCA_CALENDAR_EVENTS_PATH` > `${ORCA_CALENDAR_DATA_DIR}/events.json` > `~/.orca-calendar/events.json`.
 */
export function resolveEventsPath(env: NodeJS.ProcessEnv = process.env): string {
  const direct = env.ORCA_CALENDAR_EVENTS_PATH?.trim()
  if (direct) return path.resolve(direct)
  const dir = env.ORCA_CALENDAR_DATA_DIR?.trim()
  if (dir) return path.resolve(dir, 'events.json')
  return path.join(homedir(), '.orca-calendar', 'events.json')
}

/** Default events file path under the user's home directory (`~/.orca-calendar/events.json`). */
export const EVENTS_PATH = resolveEventsPath()

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `true` only for a real calendar day, so 2026-02-30 is refused. */
function isIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
}

/**
 * Turns the file's text into events. Never throws: invalid JSON, a missing `events` array and
 * malformed entries are dropped so one bad line cannot blank the whole calendar.
 */
export function parseEvents(raw: string): CalendarEvent[] {
  let data: unknown
  try {
    // A byte order mark would make JSON.parse throw, and some Windows editors write one.
    data = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    return []
  }
  if (!isRecord(data) || !Array.isArray(data.events)) return []

  const events: CalendarEvent[] = []
  for (const item of data.events) {
    if (!isRecord(item)) continue
    const { date, title, tag, short } = item
    if (typeof date !== 'string' || !isIsoDate(date)) continue
    if (typeof title !== 'string' || title.trim() === '') continue
    const cleanTitle = title.trim()
    const cleanTag = typeof tag === 'string' && tag.trim() !== '' ? tag.trim() : undefined
    const cleanShort = typeof short === 'string' && short.trim() !== '' ? short.trim() : undefined
    const rawLast = typeof item.last === 'string' ? item.last
      : typeof item.end === 'string' ? item.end
      : typeof item.endDate === 'string' ? item.endDate : ''
    const cleanLast = rawLast && isIsoDate(rawLast) && rawLast > date ? rawLast : undefined
    const cleanColor = typeof item.color === 'string' && /^#[a-f0-9]{6}$/i.test(item.color) ? item.color : undefined
    events.push({
      date,
      title: cleanTitle,
      ...(cleanTag ? { tag: cleanTag } : {}),
      ...(cleanShort ? { short: cleanShort } : {}),
      ...(cleanLast ? { last: cleanLast } : {}),
      ...(cleanColor ? { color: cleanColor } : {})
    })
  }
  return events
}

const COLOR_HEX = /^#[0-9a-f]{6}$/i

export function sanitizeCategories(raw: unknown): CalendarCategory[] {
  if (!Array.isArray(raw)) return []
  const out: CalendarCategory[] = []
  const seen = new Map<string, number>()
  for (const item of raw) {
    if (!isRecord(item)) continue
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    const color = typeof item.color === 'string' ? item.color.trim().toLowerCase() : ''
    if (!name || name.length > 60 || !COLOR_HEX.test(color)) continue
    const idx = seen.get(name)
    if (idx !== undefined) out[idx] = { name, color }
    else {
      seen.set(name, out.length)
      out.push({ name, color })
    }
  }
  return out
}

/** Reads the events file now. Any read or parse problem answers an empty list. */
export async function readEvents(eventsPath: string = resolveEventsPath()): Promise<CalendarEvent[]> {
  try {
    return parseEvents(await readFile(eventsPath, 'utf8'))
  } catch {
    return []
  }
}

let disposeGoogle: (()=>void)|undefined
export function deactivate(){disposeGoogle?.()}
export default function activate(orca: OrcaWorkerApi): void {
  const key = 'calendar.v4'
  let writes = Promise.resolve()
  orca.panels.handle('calendar.language', () => orca.storage.get('calendar.ui.language'))
  orca.panels.handle('calendar.setLanguage', async value => {
    if (value !== 'auto' && value !== 'zh-CN' && value !== 'en') throw new Error('invalid_language')
    await orca.storage.set('calendar.ui.language', value)
    return true
  })
  const categoriesKey = 'calendar.ui.categories'
  const defaultDeletedKey = 'calendar.ui.defaultCategoryDeleted'
  const isDefaultCatName = (v: string) => v === '工作' || v === 'Work'
  orca.panels.handle('calendar.categories', async () => ({
    categories: sanitizeCategories(await orca.storage.get(categoriesKey)),
    defaultDeleted: (await orca.storage.get(defaultDeletedKey)) === true
  }))
  orca.panels.handle('calendar.saveCategory', input =>
    exclusive(async () => {
      if (!isRecord(input)) throw new Error('请输入分类名称并选择有效颜色')
      const name = typeof input.name === 'string' ? input.name.trim() : ''
      const color = typeof input.color === 'string' ? input.color.trim().toLowerCase() : ''
      if (!name || name.length > 60 || !COLOR_HEX.test(color)) {
        throw new Error('请输入分类名称并选择有效颜色')
      }
      const list = sanitizeCategories(await orca.storage.get(categoriesKey))
      const existing = list.findIndex(item => item.name === name)
      if (existing >= 0) list[existing] = { name, color }
      else list.push({ name, color })
      await orca.storage.set(categoriesKey, JSON.parse(JSON.stringify(list)))
      if (isDefaultCatName(name)) {
        await orca.storage.set(defaultDeletedKey, false)
      }
      return { categories: list, defaultDeleted: (await orca.storage.get(defaultDeletedKey)) === true }
    })
  )
  orca.panels.handle('calendar.deleteCategory', input =>
    exclusive(async () => {
      if (!isRecord(input)) throw new Error('无效分类名称')
      const name = typeof input.name === 'string' ? input.name.trim() : ''
      if (!name) throw new Error('无效分类名称')
      const hasExplicitFallback = typeof input.fallbackName === 'string'
      const fallbackName = hasExplicitFallback ? (input.fallbackName as string).trim().slice(0, 60) : ''
      const fallbackColor = typeof input.fallbackColor === 'string' && COLOR_HEX.test(input.fallbackColor.trim())
        ? input.fallbackColor.trim().toLowerCase() : '#64748b'
      const list = sanitizeCategories(await orca.storage.get(categoriesKey))
      const next = list.filter(item => item.name !== name && !(isDefaultCatName(name) && isDefaultCatName(item.name)))
      await orca.storage.set(categoriesKey, JSON.parse(JSON.stringify(next)))
      if (isDefaultCatName(name)) {
        await orca.storage.set(defaultDeletedKey, true)
      }
      const state = await readImports()
      let updatedEvents = 0
      for (const rec of state.records) {
        if (rec.kind === 'manual' && !rec.deleted && (rec.category === name || (isDefaultCatName(name) && isDefaultCatName(rec.category || '')))) {
          rec.category = fallbackName === name ? '' : fallbackName
          rec.color = fallbackColor
          updatedEvents += 1
        }
      }
      if (updatedEvents > 0) {
        state.revision += 1
        await save(state)
      }
      return {
        categories: next,
        defaultDeleted: (await orca.storage.get(defaultDeletedKey)) === true,
        updatedEvents
      }
    })
  )
  const readImports = async ():Promise<State> => {
    const value = await orca.storage.get(key) ?? await orca.storage.get('calendar.ics.v1')
    if (value === null) return { revision: 0, records: [] }
    if (!isRecord(value) || !Number.isSafeInteger(value.revision) || !Array.isArray(value.records))
      throw new Error('导入存储异常，未覆盖')
    return value as unknown as State
  }
  const save=(s:State)=>orca.storage.set(key,JSON.parse(JSON.stringify(s)))
  function exclusive<T>(fn:()=>Promise<T>){
    const result=writes.then(fn);writes=result.then(()=>undefined,()=>undefined);return result
  }
  const google=oauth(orca.secrets,(id,grant)=>exclusive(async()=>{
    const s=await readImports()
    if(s.sync?.id&&s.sync.id!==id)throw Error('different_calendar')
    await grant();s.sync={...s.sync,id,enabled:true,error:'',retryAt:0};await save(s)
  }))
  disposeGoogle=google.dispose
  orca.panels.handle('calendar.imports', async()=>{
    const s=await readImports()
    return {revision:s.revision,records:s.records.filter(r=>!r.deleted).map(({conflict,op,origin,etag,remoteId,pending,...display})=>display)}
  })
  orca.panels.handle('calendar.edit',i=>exclusive(async()=>{const s=await readImports();edit(s,i);await save(s);return true}))
  orca.panels.handle('google.status',async()=>{
    const s=await readImports()
    return {id:s.sync?.id||'',enabled:!!s.sync?.enabled,last:s.sync?.last||0,error:s.sync?.error||google.error(),skipped:s.sync?.skipped||0,
      pending:s.records.filter(r=>r.pending).length,conflicts:s.records.filter(r=>r.conflict).map(r=>({uid:r.uid,title:r.title,version:r.conflict.version}))}
  })
  orca.panels.handle('google.prepare',async i=>{
    const cfg=(await readImports()).sync
    if(cfg?.enabled||cfg?.id&&cfg.id!==(i as any)?.id)throw Error('disconnect_or_use_same_calendar')
    return google.prepare(i)
  })
  orca.panels.handle('google.disconnect',()=>exclusive(async()=>{const s=await readImports();if(s.sync){s.sync.enabled=false;await save(s)}await google.disconnect();return true}))
  orca.panels.handle('google.resolve',i=>exclusive(async()=>{const s=await readImports();resolve(s,i);await save(s);return true}))
  orca.panels.handle('google.tick',i=>exclusive(async()=>{const s=await readImports();if(!s.sync?.enabled)return {changed:false}
    return sync(s,google.transport(s.sync.id),()=>save(s),!!(i as any)?.force)}))
  orca.panels.handle('calendar.append', (input) => {
    const result = writes.then(async () => {
      const old = await readImports()
      if (!isRecord(input) || input.revision !== old.revision || !Array.isArray(input.records))
        throw new Error('数据已变化，请重新预览')
      const records = old.records as Array<{uid: string, kind?: string}>
      const identity = (r: {uid: string, kind?: unknown}) => (r.kind === 'manual' ? 'm:' : 'i:') + r.uid
      const keys = new Set(records.map(identity))
      const added = input.records.filter(r => {
        if (!isRecord(r) || typeof r.uid !== 'string' || !r.uid || typeof r.title !== 'string' ||
            typeof r.source !== 'string' || !isRecord(r.start)) throw new Error('导入记录无效')
        const id = identity({uid: r.uid, kind: r.kind})
        if (keys.has(id)) return false
        keys.add(id)
        return true
      })
      if (added.length) await save({ ...old, revision: Number(old.revision) + 1, records: [...records, ...added] as State['records'] })
      return { added: added.length }
    })
    writes = result.then(() => undefined, () => undefined)
    return result
  })
  // Every request re-reads the file, so a JSON edit shows on the panel's next refresh.
  orca.panels.handle('calendar.events', async () => ({ events: await readEvents() }))
}

