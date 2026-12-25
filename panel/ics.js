/* Offline parser and range expansion. No ICS URL, alarm or attachment is executed. */
;(function (g) {
  'use strict'
  const DT = g.luxon.DateTime, Rule = g.rrule.RRule
  const fail = message => { throw new Error(message) }
  const dt = s => DT.fromISO(s.value, { zone: s.zone || 'local' })
  const wall = s => DT.fromISO(s.value.replace(/Z$/, ''), { zone: 'utc' })
  const at = (ms, zone) => DT.fromMillis(ms, { zone: 'utc' }).setZone(zone || 'local', { keepLocalTime: true })
  function stamp(prop, value) {
    const day = prop.type === 'date'
    if (!(day ? /^\d{4}-\d\d-\d\d$/ : /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ?$/).test(value)) fail('无效日期或不支持的日期类型')
    const zone = day ? null : value.endsWith('Z') ? 'UTC' : prop.getParameter('tzid') || null
    const s = { value, zone, day }
    if (!dt(s).isValid) fail('无效日期或未识别的时区：' + (zone || value))
    return s
  }
  function parse(text, filename) {
    if (text.length > 1024 * 1024) fail('文件超过 1 MiB')
    const root = new g.ICAL.Component(g.ICAL.parse(text.replace(/^\uFEFF/, '')))
    if (root.name !== 'vcalendar') fail('不是 VCALENDAR 文件')
    const method = String(root.getFirstPropertyValue('method') || 'PUBLISH').toUpperCase()
    if (method !== 'PUBLISH') fail('不导入会议请求或撤销消息')
    const seen = new Map(), records = []
    for (const e of root.getAllSubcomponents('vevent')) {
      const p = name => e.getFirstProperty(name)
      const value = name => String(e.getFirstPropertyValue(name) || '').trim()
      const uid = value('uid'), title = value('summary') || '无标题'
      if (!uid || !p('dtstart')) fail('每项须有 UID 和 DTSTART')
      if (p('recurrence-id') || p('exrule') || value('status').toUpperCase() === 'CANCELLED')
        fail('含改单次或取消的系列，本文件未导入')
      const get = prop => stamp(prop, prop.toJSON()[3])
      const start = get(p('dtstart')), end = p('dtend') && get(p('dtend'))
      if (end && (start.day !== end.day || dt(end) <= dt(start))) fail('结束日期或类型不合法')
      if (p('duration') && end) fail('不能同时指定 DTEND 和 DURATION')
      const elapsed = end ? (start.day ? wall(end) - wall(start) : dt(end) - dt(start)) :
        p('duration') ? e.getFirstPropertyValue('duration').toSeconds() * 1000 : start.day ? 86400000 : 0
      if (!Number.isFinite(elapsed) || elapsed < 0 || (start.day && (!elapsed || elapsed % 86400000))) fail('无效时长')
      if (!start.day && p('duration') && /[DW]/.test(String(e.getFirstPropertyValue('duration'))))
        fail('跨日定时 DURATION 暂不支持，请改用 DTEND')
      const rules = e.getAllProperties('rrule')
      if (rules.length > 1) fail('不支持多条 RRULE')
      let rule = null, until = null
      if (rules.length) {
        rule = e.getFirstPropertyValue('rrule').toString()
        if (!/(?:^|;)FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(?:;|$)/.test(rule) ||
          rule.split(';').some(k => !/^(FREQ|INTERVAL|COUNT|UNTIL|WKST|BYDAY|BYMONTH|BYMONTHDAY|BYSETPOS)=/.test(k)))
          fail('仅支持按日、周、月、年重复的日历规则')
        const opts = Rule.parseString(rule)
        if ((opts.interval != null && opts.interval < 1) || (opts.count != null && opts.count < 1)) fail('重复间隔或次数无效')
        // Compare UNTIL as an actual instant; rrule itself operates on wall-clock coordinates.
        const limit = /(?:^|;)UNTIL=([^;]+)/.exec(rule)
        if (limit) {
          const compact = limit[1], z = compact.endsWith('Z') ? 'UTC' : start.zone
          until = DT.fromISO(compact, { zone: z || 'local' }).toMillis()
          if (!Number.isFinite(until)) fail('无效的重复截止时间')
        }
      }
      function dates(name) {
        return e.getAllProperties(name).flatMap(prop => prop.toJSON().slice(3).map(v => {
          const s = stamp(prop, v)
          if (s.day !== start.day) fail('例外日期类型与 DTSTART 不匹配')
          return s
        }))
      }
      const rec = { uid, title, untitled: !value('summary'), start, elapsed, rule, until, plus: dates('rdate'), minus: dates('exdate'), source: filename }
      if (seen.has(uid) && seen.get(uid) !== JSON.stringify(rec)) fail('同一 UID 含不同版本，本文件未导入')
      seen.set(uid, JSON.stringify(rec))
      records.push(rec)
    }
    if (!records.length) fail('没有 VEVENT 事项')
    return records
  }
  function preview(records, existing) {
    const keys = new Set(existing.filter(r => r.kind !== 'manual').map(r => r.uid))
    return records.map(record => {
      const duplicate = keys.has(record.uid)
      keys.add(record.uid)
      return { record, duplicate }
    })
  }
  function expand(records, lo, hi) {
    const lower = DT.fromISO(lo).startOf('day'), upper = DT.fromISO(hi).startOf('day')
    const out = []
    for (const rec of records) {
      const { start, elapsed } = rec
      const skip = new Set(rec.minus.map(s => +dt(s))), starts = new Map()
      function add(t) {
        if (skip.has(+t) || starts.has(+t)) return
        const local = t.toLocal()
        const end = start.day ? local.plus({ days: elapsed / 86400000 }) : local.plus({ milliseconds: elapsed })
        if (local >= upper || (elapsed ? end <= lower : local < lower)) return
        starts.set(+t, true)
        out.push({ date: local.toISODate(), last: (elapsed ? end.minus({ milliseconds: 1 }) : local).toISODate(),
          time: start.day ? '' : local.toFormat('HH:mm') + (elapsed ? '–' + end.toFormat(end.toISODate() === local.toISODate() ? 'HH:mm' : 'MM/dd HH:mm') : ''),
          title: rec.title, uid:rec.uid, kind:rec.kind, subtitle:rec.subtitle, notes:rec.notes || '', category:rec.category, color:rec.color, untitled: rec.untitled, tag: rec.kind === 'manual' ? '手动' : 'ICS', source: rec.source })
      }
      add(dt(start))
      for (const s of rec.plus) add(dt(s))
      if (!rec.rule || (rec.until !== null && rec.until + elapsed < +lower - 86400000)) continue
      const opts = Rule.parseString(rec.rule)
      const from = lower.minus({ milliseconds: elapsed, days: 2 }).toJSDate()
      const to = upper.plus({ days: 2 }).toJSDate()
      opts.dtstart = wall(start).toJSDate()
      delete opts.until
      for (const occurrence of new Rule(opts, true).between(from, to, true)) {
        const actual = at(+occurrence, start.zone)
        if (rec.until === null || +actual <= rec.until) add(actual)
      }
    }
    return out
  }
  g.CalendarIcs = { parse, preview, expand, localStart: s => dt(s).toLocal().toFormat(s.day ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm') }
})(globalThis)
