// Runs src/worker.ts's activate(orca) with the orca object Orca passes, over a mock host.
import path from 'node:path'
import { homedir } from 'node:os'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { parseEvents, resolveEventsPath } from './worker'
import * as main from './worker'

test('resolves events path from env overrides or default home directory', () => {
  assert.equal(resolveEventsPath({}), path.join(homedir(), '.orca-calendar', 'events.json'))
  assert.equal(
    resolveEventsPath({ ORCA_CALENDAR_DATA_DIR: '/tmp/cal-data' }),
    path.resolve('/tmp/cal-data', 'events.json')
  )
  assert.equal(
    resolveEventsPath({
      ORCA_CALENDAR_DATA_DIR: '/tmp/cal-data',
      ORCA_CALENDAR_EVENTS_PATH: '/tmp/custom/my-events.json'
    }),
    path.resolve('/tmp/custom/my-events.json')
  )
})

test('parses valid events and drops malformed entries', () => {
  const events = parseEvents(
    JSON.stringify({
      events: [
        { date: '2026-12-13', title: '示例生日提醒', tag: '生日' },
        { date: '2026-02-30', title: '不存在的日期' },
        { date: '2026-12-14' },
        { date: '2026-12-15', title: '  无标签  ' },
        { date: '2027-01-11', title: '多天事项', last: '2027-01-17', color: '#bf357d' },
        { date: '2027-02-01', title: '结束日别名', end: '2027-02-03' },
        { date: '2027-03-01', title: '结束日早于开始日', last: '2027-02-01' },
        { date: '2027-03-02', title: '坏颜色', color: 'red' },
        { date: '2027-03-03', title: '结束日不是日期', last: '2027-02-30' },
        { date: 'bad', title: '坏日期' },
        '不是对象'
      ]
    })
  )
  assert.deepEqual(events, [
    { date: '2026-12-13', title: '示例生日提醒', tag: '生日' },
    { date: '2026-12-15', title: '无标签' },
    { date: '2027-01-11', title: '多天事项', last: '2027-01-17', color: '#bf357d' },
    { date: '2027-02-01', title: '结束日别名', last: '2027-02-03' },
    { date: '2027-03-01', title: '结束日早于开始日' },
    { date: '2027-03-02', title: '坏颜色' },
    { date: '2027-03-03', title: '结束日不是日期' }
  ])
})

test('broken JSON or a missing events array answers an empty list', () => {
  assert.deepEqual(parseEvents('{不是 JSON'), [])
  assert.deepEqual(parseEvents('{"events":"不是数组"}'), [])
  assert.deepEqual(parseEvents('null'), [])
  assert.deepEqual(parseEvents('\uFEFF{"events":[]}'), [])
})

test('synthetic import storage is append-only and deduplicates', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  const record = {uid:'synthetic', title:'Fixture', source:'fixture.ics', start:{day:true}}
  assert.deepEqual(await worker.request('calendar.imports'), { revision:0, records:[] })
  assert.deepEqual(await worker.request('calendar.append', {revision:0,records:[record, record]}), {added:1})
  assert.deepEqual(await worker.request('calendar.append', {revision:1,records:[record]}), {added:0})
  assert.deepEqual(await worker.request('calendar.imports'), { revision:1, records:[record] })
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('custom categories persist, update colors on duplicate name, delete default/all safely, and reject bad input', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  assert.deepEqual(await worker.request('calendar.categories'), { categories: [], defaultDeleted: false })
  assert.deepEqual(
    await worker.request('calendar.saveCategory', { name: '  直播排期 ', color: '#F43F5E' }),
    { categories: [{ name: '直播排期', color: '#f43f5e' }], defaultDeleted: false }
  )
  assert.deepEqual(
    await worker.request('calendar.saveCategory', { name: '出行', color: '#0ea5e9' }),
    {
      categories: [
        { name: '直播排期', color: '#f43f5e' },
        { name: '出行', color: '#0ea5e9' }
      ],
      defaultDeleted: false
    }
  )
  assert.deepEqual(
    await worker.request('calendar.saveCategory', { name: '直播排期', color: '#a855f7' }),
    {
      categories: [
        { name: '直播排期', color: '#a855f7' },
        { name: '出行', color: '#0ea5e9' }
      ],
      defaultDeleted: false
    }
  )
  assert.deepEqual(await worker.request('calendar.categories'), {
    categories: [
      { name: '直播排期', color: '#a855f7' },
      { name: '出行', color: '#0ea5e9' }
    ],
    defaultDeleted: false
  })
  await assert.rejects(() => worker.request('calendar.saveCategory', { name: '   ', color: '#4684d5' }))
  await assert.rejects(() => worker.request('calendar.saveCategory', { name: '坏色', color: 'pink' }))
  // Verify manual edit stores notes and normalized lowercase color without affecting categories
  await worker.request('calendar.saveCategory', { name: '工资', color: '#22C55E' })
  const cats = await worker.request('calendar.categories')
  assert.deepEqual(cats.categories.find((c: { name: string }) => c.name === '工资'), { name: '工资', color: '#22c55e' })
  await worker.request('calendar.edit', {
    revision: 0,
    action: 'create',
    record: {
      uid: 'u-notes-1',
      title: '发薪日',
      subtitle: '工资',
      notes: '第一行说明\n第二行备注',
      category: '工资',
      color: '#22C55E',
      start: { day: true, value: '2026-12-30', zone: null },
      elapsed: 86400000
    }
  })
  const saved = await worker.request('calendar.imports')
  assert.equal(saved.records[0].notes, '第一行说明\n第二行备注')
  assert.equal(saved.records[0].color, '#22c55e')
  assert.equal(saved.records[0].category, '工资')
  // Deleting a category removes it and safely migrates manual events to fallback category + color
  const delRes = await worker.request('calendar.deleteCategory', { name: '工资', fallbackName: '工作', fallbackColor: '#4684d5' })
  assert.equal(delRes.updatedEvents, 1)
  assert.equal(delRes.categories.some((c: { name: string }) => c.name === '工资'), false)
  const afterDel = await worker.request('calendar.imports')
  assert.equal(afterDel.records[0].category, '工作')
  assert.equal(afterDel.records[0].color, '#4684d5')
  // Deleting default category '工作' marks defaultDeleted=true and migrates events to uncategorized ('')
  const delWork = await worker.request('calendar.deleteCategory', { name: '工作', fallbackName: '', fallbackColor: '#64748b' })
  assert.equal(delWork.defaultDeleted, true)
  assert.equal(delWork.updatedEvents, 1)
  const afterWorkDel = await worker.request('calendar.imports')
  assert.equal(afterWorkDel.records[0].category, '')
  assert.equal(afterWorkDel.records[0].color, '#64748b')
  const catsAfterWork = await worker.request('calendar.categories')
  assert.equal(catsAfterWork.defaultDeleted, true)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})
