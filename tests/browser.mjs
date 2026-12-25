// Requires playwright-core and a local Chromium. Only synthetic content reaches the frame.
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'
import activate from '../src/worker.ts'
const {chromium} = createRequire(import.meta.url)(process.env.PW_MODULE || 'playwright-core')
const base = fileURLToPath(new URL('../panel/',import.meta.url))

const weekSpanA = Array.from({length:7},(_,i)=>({date:`2027-01-${String(8+i).padStart(2,'0')}`,
  title:`合成跨周直播A（第 ${i+1}/14 天）`,short:`跨周直播A${i+1}`,tag:'直播'}))
const weekSpanB = Array.from({length:7},(_,i)=>({date:`2027-01-${String(15+i).padStart(2,'0')}`,
  title:`合成跨周直播B（第 ${i+8}/14 天）`,short:`跨周直播B${i+1}`,tag:'直播'}))
const weekSpanC = Array.from({length:7},(_,i)=>({date:`2027-01-${String(15+i).padStart(2,'0')}`,
  title:`合成跨周活动C（第 ${i+1}/7 天）`,short:`跨周活动C${i+1}`,tag:'直播'}))
const orig = [
  {date:'2026-12-20',title:'older'},
  {date:'2026-12-21',title:'boundary'},
  {date:'2026-12-24',title:'today'},
  {date:'2099-06-12',title:'far'},
  ...weekSpanA,
  {date:'2027-01-08',title:'合成出行样例',short:'出行样例',tag:'出行'},
  ...weekSpanB,
  ...weekSpanC,
  {date:'2027-01-15',title:'合成返程样例',short:'返程样例',tag:'出行'},
  {date:'2027-01-15',title:'合成版本上线',short:'版本上线',tag:'游戏'},
  {date:'2027-01-20',title:'合成中旬更新',short:'中旬更新',tag:'游戏'}
]

const handlers = new Map(), data = new Map()
activate({panels:{handle:(name,fn)=>handlers.set(name,fn)},storage:{
  get: async k => structuredClone(data.get(k) ?? null), set: async(k,v) => data.set(k,structuredClone(v)) }})

async function assertNoEventOverlap(page, label) {
  const overlaps = await page.evaluate(() => {
    const rects = [...document.querySelectorAll('.fc-daygrid-event')]
      .filter(el => {
        const st = getComputedStyle(el)
        const h = el.closest('.fc-daygrid-event-harness')
        const hs = h ? getComputedStyle(h) : st
        return st.display !== 'none' && hs.visibility !== 'hidden'
      })
      .map(el => {
        const r = el.getBoundingClientRect()
        return { text: el.textContent.trim(), left: r.left, right: r.right, top: r.top, bottom: r.bottom }
      })
    const bad = []
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i], b = rects[j]
        const xOver = Math.min(a.right, b.right) - Math.max(a.left, b.left)
        const yOver = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
        if (xOver > 1.5 && yOver > 1.5) bad.push({ a, b, xOver, yOver })
      }
    }
    return bad
  })
  assert.equal(overlaps.length, 0, `${label} overlap: ${JSON.stringify(overlaps)}`)
}

const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true})
try {
  const context = await browser.newContext({timezoneId:'Asia/Shanghai',viewport:{width:340,height:860}})
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e=>errors.push(e.message))
  await page.exposeFunction('mockRequest', async ({name,input})=>{
    return {output:name==='calendar.events' ? {events:structuredClone(orig)} : await handlers.get(name)(input)}
  })
  await page.addInitScript(()=>{window.orca={locale:'zh-CN',host:{has:()=>true,call:(_,params)=>window.mockRequest(params)}}})
  await page.route('https://fixture.invalid/**',async route=>{
    const file = new URL(route.request().url()).pathname.slice(1) || 'index.html'
    const ext=path.extname(file)
    await route.fulfill({body:await readFile(path.join(base,file)),contentType:({'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css'})[ext] || 'application/json'})
  })
  await page.clock.setFixedTime(new Date('2026-12-23T16:30:00Z'))
  await page.goto('https://fixture.invalid/')
  page.setDefaultTimeout(6000)
  const loc=s=>page.locator(s), click=s=>loc(s).click()
  const shown=async t=>{await page.waitForFunction(t=>document.querySelector('#allList').innerText.includes(t),t)}

  await shown('boundary')
  assert.equal(await page.title(), '日历')
  assert.equal(await loc('.cal-app').getAttribute('aria-label'), '日历')

  // 1. 顶部标题：无下拉箭头，阳历年月与农历年月同行并排显示
  assert.equal(await loc('.cal-ym-caret').count(), 0)
  const titleGeo = await page.evaluate(() => {
    const ym = document.querySelector('#ymLabel').getBoundingClientRect()
    const ln = document.querySelector('#lunarYmLabel').getBoundingClientRect()
    return {
      dy: Math.abs((ym.top + ym.bottom) / 2 - (ln.top + ln.bottom) / 2),
      gap: ln.left - ym.right,
      overflow: document.documentElement.scrollWidth - innerWidth
    }
  })
  assert.ok(titleGeo.dy <= 4 && titleGeo.gap >= 0 && titleGeo.overflow <= 0, JSON.stringify(titleGeo))

  // 2. 齿轮设置按钮与设置页已彻底移除
  assert.equal(await loc('#settingsBtn, #settings').count(), 0)

  // 3. 日期数字与农历/节日居中对齐保持精准（当天有事件同行居中，当天无事件上下居中且放大）
  await page.waitForTimeout(60)
  const alignCheck = await page.evaluate(() => ['2026-12-01', '2026-12-23', '2026-12-24'].map(d => {
    const cell = document.querySelector(`[data-date="${d}"].fc-daygrid-day`)
    const emptyDay = cell.classList.contains('cal-day-empty')
    const cr = cell.getBoundingClientRect()
    const cellMidX = (cr.left + cr.right) / 2
    const nr = cell.querySelector('.cal-daynum').getBoundingClientRect()
    const lr = cell.querySelector('.cal-lunar').getBoundingClientRect()
    if (emptyDay) {
      return { d, emptyDay, numDx: Math.abs((nr.left + nr.right) / 2 - cellMidX), lunDx: Math.abs((lr.left + lr.right) / 2 - cellMidX), stacked: lr.top >= nr.bottom - 1 }
    }
    const pairMidX = (Math.min(nr.left, lr.left) + Math.max(nr.right, lr.right)) / 2
    return { d, emptyDay, dx: Math.abs(pairMidX - cellMidX), dy: Math.abs((nr.top + nr.bottom) / 2 - (lr.top + lr.bottom) / 2) }
  }))
  assert.equal(alignCheck[0].emptyDay, true, '2026-12-01 should be empty day')
  assert.equal(alignCheck[1].emptyDay, true, '2026-12-23 in event week should still be empty day')
  assert.equal(alignCheck[2].emptyDay, false, '2026-12-24 has event so not empty day')
  for (const c of alignCheck) {
    if (c.emptyDay) assert.ok(c.numDx <= 2.5 && c.lunDx <= 2.5 && c.stacked, JSON.stringify(c))
    else assert.ok(c.dx <= 2.5 && c.dy <= 1.5, JSON.stringify(c))
  }

  // 单排紧凑「年 / 月 / 日 + 跳转」：支持仅年、年月、年月日，拒绝非法日期
  await click('#ymTrigger')
  await page.waitForSelector('#jumpPopover:not([hidden])')
  assert.equal(await loc('#jumpMonths, #jumpYear').count(), 0)
  const jumpRowGeo = await page.evaluate(() => {
    const y = document.querySelector('#jumpYearInput').getBoundingClientRect()
    const m = document.querySelector('#jumpMonthInput').getBoundingClientRect()
    const d = document.querySelector('#jumpDayInput').getBoundingClientRect()
    const g = document.querySelector('#jumpDateGo').getBoundingClientRect()
    return { ymDy: Math.abs(y.top - m.top), mdDy: Math.abs(m.top - d.top), dgDy: Math.abs(d.top - g.top), right: g.right, win: innerWidth }
  })
  assert.ok(jumpRowGeo.ymDy <= 3 && jumpRowGeo.mdDy <= 3 && jumpRowGeo.dgDy <= 3 && jumpRowGeo.right <= jumpRowGeo.win, JSON.stringify(jumpRowGeo))
  if(process.env.CAL_SHOT) await page.screenshot({path:process.env.CAL_SHOT.replace('.png','-jump-row.png')})

  // 非法日期校验
  await loc('#jumpYearInput').fill('2026'); await loc('#jumpMonthInput').fill('2'); await loc('#jumpDayInput').fill('30')
  await click('#jumpDateGo')
  assert.ok((await loc('#jumpError').innerText()).length > 0)

  // 只填年份 -> 跳到 2028年1月
  await loc('#jumpYearInput').fill('2028'); await loc('#jumpMonthInput').fill(''); await loc('#jumpDayInput').fill('')
  await click('#jumpDateGo')
  await page.waitForSelector('#jumpPopover', { state: 'hidden' })
  assert.match(await loc('#ymLabel').innerText(), /2028年1月/)

  // 年+月 -> 跳到 2027年1月
  await click('#ymTrigger')
  await loc('#jumpYearInput').fill('2027'); await loc('#jumpMonthInput').fill('1')
  await click('#jumpDateGo')
  assert.match(await loc('#ymLabel').innerText(), /2027年1月/)
  await page.waitForTimeout(80)
  await assertNoEventOverlap(page, '2027-01 via year+month jump')

  // 2. 月历高度单调性（有事件周 >= 空周基准）、按天无事件放大、最多 3 排 + 不增高 +N 角标与弹窗
  const gridAudit = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.fc-daygrid-body tbody tr')]
    const rowStats = rows.map((tr, i) => ({
      i,
      allEmpty: [...tr.querySelectorAll('.fc-daygrid-day')].every(td => td.classList.contains('cal-day-empty')),
      height: Math.round(tr.getBoundingClientRect().height)
    }))
    const jan09Empty = document.querySelector('.fc-daygrid-day[data-date="2027-01-09"]').classList.contains('cal-day-empty')
    const jan22Empty = document.querySelector('.fc-daygrid-day[data-date="2027-01-22"]').classList.contains('cal-day-empty')
    const jan22Font = parseFloat(getComputedStyle(document.querySelector('.fc-daygrid-day[data-date="2027-01-22"] .cal-daynum')).fontSize)
    const jan20Font = parseFloat(getComputedStyle(document.querySelector('.fc-daygrid-day[data-date="2027-01-20"] .cal-daynum')).fontSize)
    const jan15Badge = document.querySelector('.fc-daygrid-day[data-date="2027-01-15"] .cal-more-badge')?.textContent.trim() || ''

    function measureCellGaps(dateStr) {
      const cell = document.querySelector(`.fc-daygrid-day[data-date="${dateStr}"]`)
      const cr = cell.getBoundingClientRect()
      const tr = cell.querySelector('.fc-daygrid-day-top').getBoundingClientRect()
      const evs = [...document.querySelectorAll('.fc-daygrid-event')]
        .filter(el => {
          const st = getComputedStyle(el)
          const h = el.closest('.fc-daygrid-event-harness')
          return st.display !== 'none' && (!h || getComputedStyle(h).visibility !== 'hidden')
        })
        .map(el => el.getBoundingClientRect())
        .filter(r => r.height > 0 && r.left < cr.right - 2 && r.right > cr.left + 2 && r.top >= cr.top && r.bottom <= cr.bottom + 1)
        .sort((a, b) => a.top - b.top)
      const gaps = [tr.top - cr.top]
      if (evs.length) {
        gaps.push(evs[0].top - tr.bottom)
        for (let i = 1; i < evs.length; i++) gaps.push(evs[i].top - evs[i - 1].bottom)
        gaps.push(cr.bottom - evs[evs.length - 1].bottom)
      }
      return { dateStr, evCount: evs.length, gaps: gaps.map(v => Number(v.toFixed(1))), spread: Number((Math.max(...gaps) - Math.min(...gaps)).toFixed(1)) }
    }

    return { rowStats, jan09Empty, jan22Empty, jan22Font, jan20Font, jan15Badge, jan08: measureCellGaps('2027-01-08'), jan15: measureCellGaps('2027-01-15'), jan20: measureCellGaps('2027-01-20') }
  })
  // 跨多天覆盖的 1/9 不是空天；同周无事件的 1/22 是空天且字号大于有事件的 1/20
  assert.equal(gridAudit.jan09Empty, false, JSON.stringify(gridAudit))
  assert.equal(gridAudit.jan22Empty, true, JSON.stringify(gridAudit))
  assert.ok(gridAudit.jan22Font > gridAudit.jan20Font, JSON.stringify(gridAudit))
  // 1/15 共 4 项 -> 最多显示 3 排 + 紧凑 +1 角标，且第 3 周与第 4 周（3 排）高度一致（+1 不增高）
  assert.equal(gridAudit.jan15.evCount, 3, JSON.stringify(gridAudit.jan15))
  assert.equal(gridAudit.jan15Badge, '+1', JSON.stringify(gridAudit))
  assert.equal(gridAudit.jan20.evCount, 3, JSON.stringify(gridAudit.jan20))
  assert.ok(Math.abs(gridAudit.rowStats[2].height - gridAudit.rowStats[3].height) <= 2, JSON.stringify(gridAudit.rowStats))
  // 所有有事件周均 >= 空周基准
  const emptyBaseH = gridAudit.rowStats[0].height
  for (const r of gridAudit.rowStats) {
    if (!r.allEmpty) assert.ok(r.height >= emptyBaseH, `event row shorter than empty baseline: ${JSON.stringify(gridAudit.rowStats)}`)
  }
  assert.ok(gridAudit.jan08.spread <= 2.5 && gridAudit.jan15.spread <= 2.5 && gridAudit.jan20.spread <= 2.5, JSON.stringify(gridAudit))
  if(process.env.CAL_SHOT) await page.screenshot({path:process.env.CAL_SHOT.replace('.png','-jan2027-340.png')})

  // 点击 +1 角标弹出当天全部 4 项事件紧凑卡片
  await loc('.fc-daygrid-day[data-date="2027-01-15"] .cal-more-badge').click()
  await page.waitForSelector('#dayMorePopover:not([hidden])')
  const morePopCount = await loc('#dayMorePopover .cal-more-pop-row').count()
  assert.equal(morePopCount, 4, 'popover should show all 4 events on 2027-01-15')
  if(process.env.CAL_SHOT) await page.screenshot({path:process.env.CAL_SHOT.replace('.png','-more-pop.png')})
  await page.keyboard.press('Escape')
  await page.waitForSelector('#dayMorePopover', { state: 'hidden' })

  // 600px 宽屏同样零重叠且有事件周 >= 空周
  await page.setViewportSize({width:600,height:860})
  await page.waitForTimeout(100)
  await assertNoEventOverlap(page, '2027-01 600px')
  if(process.env.CAL_SHOT) await page.screenshot({path:process.env.CAL_SHOT.replace('.png','-jan2027-600.png')})
  await page.setViewportSize({width:340,height:860})
  await page.waitForTimeout(100)

  // 年+月+日 -> 定位到 2027-01-15
  await click('#ymTrigger')
  await loc('#jumpYearInput').fill('2027'); await loc('#jumpMonthInput').fill('1'); await loc('#jumpDayInput').fill('15')
  await click('#jumpDateGo')
  assert.equal(await loc('.cal-selected').getAttribute('data-date'), '2027-01-15')

  // 3. 右键日期格弹出快捷菜单「＋ 新增事项」，以该日期为默认开始/结束日期
  await loc('[data-date="2027-01-12"].fc-daygrid-day').click({ button: 'right' })
  await page.waitForSelector('#dayContextMenu:not([hidden])')
  const ctxGeo = await page.evaluate(() => {
    const r = document.querySelector('#dayContextMenu').getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, winW: innerWidth, winH: innerHeight,
      text: document.querySelector('#dayContextMenu').innerText }
  })
  assert.ok(ctxGeo.left >= 0 && ctxGeo.right <= ctxGeo.winW && ctxGeo.text.includes('新增事项'), JSON.stringify(ctxGeo))
  if(process.env.CAL_SHOT) await page.screenshot({path:process.env.CAL_SHOT.replace('.png','-context-menu.png')})
  await click('#ctxNewEventBtn')
  await page.waitForSelector('#manualForm:not([hidden])')
  assert.equal(await loc('#newDate').inputValue(), '2027-01-12')
  assert.equal(await loc('#newEndDate').inputValue(), '2027-01-12')

  // 3. 保存按钮已移至右上角（与左上返回键同行对应），底部无多余保存行
  const headSaveGeo = await page.evaluate(() => {
    const back = document.querySelector('#backManual').getBoundingClientRect()
    const head = document.querySelector('#formHeading').getBoundingClientRect()
    const save = document.querySelector('#saveManual').getBoundingClientRect()
    return { dy: Math.abs(back.top - save.top), saveRightOfHead: save.left >= head.right - 2, saveInHead: !!document.querySelector('.cal-editor-head #saveManual') }
  })
  assert.ok(headSaveGeo.saveInHead && headSaveGeo.dy <= 3 && headSaveGeo.saveRightOfHead, JSON.stringify(headSaveGeo))

  // 1. 分类下拉：无「默认」小标签，且包括「工作」在内的所有分类均带清晰垃圾桶删除按钮
  const caretSize = await page.evaluate(() => {
    const r = document.querySelector('.cal-cat-trigger-caret').getBoundingClientRect()
    return { w: r.width, h: r.height }
  })
  assert.ok(caretSize.w >= 15 && caretSize.h >= 15, JSON.stringify(caretSize))

  await click('#categoryTrigger')
  await page.waitForSelector('#categoryMenu:not([hidden])')
  assert.equal(await loc('#categoryMenu .cal-cat-badge').count(), 0)
  assert.ok(!(await loc('#categoryMenu').innerText()).includes('默认'))
  assert.equal(await loc('#categoryMenu .cal-cat-del[data-delete-category="工作"]').count(), 1)
  if(process.env.CAL_SHOT) await page.screenshot({path:process.env.CAL_SHOT.replace('.png','-cat-menu.png')})

  // 测试删除「工作」分类 -> 确认删除 -> 安全回退至「未分类」
  await click('#categoryMenu .cal-cat-del[data-delete-category="工作"]')
  await page.waitForSelector('#catDeleteConfirm:not([hidden])')
  assert.ok((await loc('#catDeleteMsg').innerText()).includes('未分类'))
  await click('#confirmDeleteCat')
  await page.waitForSelector('#catDeleteConfirm', { state: 'hidden' })
  assert.equal(await loc('#activeCategoryName').innerText(), '未分类')

  // 重新打开分类菜单确认「工作」已被彻底删除，再点「＋ 新增分类」创建「工资」
  await click('#categoryTrigger')
  await page.waitForSelector('#categoryMenu:not([hidden])')
  assert.equal(await loc('#categoryMenu .cal-combo-option[data-category-name="工作"]').count(), 0)

  // 新增分类面板：「新增分类」内嵌在输入框内、无顶部标题行、保存按钮同行、关闭键 × 在面板右下角
  await click('#addCategoryBtn')
  await page.waitForSelector('#newCategoryBox:not([hidden])')
  assert.equal(await loc('#cancelNewCategory, .cal-newcat-head').count(), 0)
  const newCatGeo = await page.evaluate(() => {
    const wrap = document.querySelector('.cal-newcat-input-wrap').getBoundingClientRect()
    const prefix = document.querySelector('.cal-newcat-prefix').getBoundingClientRect()
    const inp = document.querySelector('#newCategoryName').getBoundingClientRect()
    const btn = document.querySelector('#saveNewCategory').getBoundingClientRect()
    const close = document.querySelector('#closeNewCategory').getBoundingClientRect()
    const swatches = document.querySelector('#newCategorySwatches').getBoundingClientRect()
    return {
      prefixText: document.querySelector('.cal-newcat-prefix').innerText.trim(),
      prefixInsideWrap: prefix.left >= wrap.left && prefix.right <= inp.left + 2,
      rowDy: Math.abs(wrap.top - btn.top),
      btnRightOfWrap: btn.left > wrap.right,
      closeBottomRight: close.top >= wrap.bottom && close.left >= swatches.right - 2
    }
  })
  assert.equal(newCatGeo.prefixText, '新增分类', JSON.stringify(newCatGeo))
  assert.ok(newCatGeo.prefixInsideWrap && newCatGeo.rowDy <= 3 && newCatGeo.btnRightOfWrap && newCatGeo.closeBottomRight, JSON.stringify(newCatGeo))
  await loc('#newCategoryName').fill('工资')
  await loc('#newCategorySwatches .cal-swatch').nth(2).click() // #22c55e 绿色
  if(process.env.CAL_SHOT) await page.screenshot({path:process.env.CAL_SHOT.replace('.png','-newcat-box.png')})
  await click('#saveNewCategory')
  await page.waitForSelector('#newCategoryBox', { state: 'hidden' })
  assert.equal(await loc('#activeCategoryName').innerText(), '工资')

  // 5. 单一返回键（无右上关闭键、无底部取消键）+ 返回后保留草稿 + 重开恢复 + 清空/保存清除草稿
  assert.equal(await loc('#closeManual, #cancelManual').count(), 0)
  assert.equal(await loc('#backManual').count(), 1)
  await loc('#newTitle').fill('草稿测试事项')
  await loc('#subtitle').fill('草稿简称')
  await loc('#newMultiDay').check()
  await loc('#newEndDate').fill('2027-01-14')
  await click('#modeTimed')
  await loc('#newStart').fill('14:00'); await loc('#newEnd').fill('15:30')
  await loc('#eventNotes').fill('第一行草稿\n第二行草稿')
  if(process.env.CAL_SHOT) await page.screenshot({path:process.env.CAL_SHOT.replace('.png','-editor-draft.png')})

  // 点返回 -> 列表恢复可见，草稿被保留
  await click('#backManual')
  await page.waitForSelector('#manualForm', { state: 'hidden' })
  // 重新打开「＋ 新增」-> 全部草稿字段精确恢复！
  await click('#newBtn')
  await page.waitForSelector('#manualForm:not([hidden])')
  assert.equal(await loc('#newTitle').inputValue(), '草稿测试事项')
  assert.equal(await loc('#subtitle').inputValue(), '草稿简称')
  assert.equal(await loc('#eventNotes').inputValue(), '第一行草稿\n第二行草稿')
  assert.equal(await loc('#activeCategoryName').innerText(), '工资')
  assert.equal(await loc('#newDate').inputValue(), '2027-01-12')
  assert.equal(await loc('#newEndDate').inputValue(), '2027-01-14')
  assert.ok(await loc('#newMultiDay').isChecked())
  assert.ok(!(await loc('#newAllDay').isChecked()))
  assert.equal(await loc('#newStart').inputValue(), '14:00')
  assert.equal(await loc('#newEnd').inputValue(), '15:30')
  assert.ok(await loc('#discardDraftBtn').isVisible())

  // 点「清空草稿」-> 重置回空白默认态
  await click('#discardDraftBtn')
  assert.equal(await loc('#newTitle').inputValue(), '')
  assert.equal(await loc('#newDate').inputValue(), '2026-12-24')
  assert.ok(await loc('#discardDraftBtn').isHidden())

  // 正式保存一条事件 -> 保存后草稿清空，且右键该日期菜单出现安全「编辑」入口
  await loc('#newTitle').fill('每月发薪日')
  await loc('#subtitle').fill('发工资')
  await click('#categoryTrigger')
  await loc('#categoryMenu .cal-combo-option[data-category-name="工资"]').click()
  await loc('#newDate').fill('2026-12-25')
  await loc('#eventNotes').fill('核对明细')
  await click('#saveManual')
  await shown('每月发薪日')
  await click('#newBtn')
  assert.equal(await loc('#newTitle').inputValue(), '')
  await click('#backManual')

  await loc('[data-date="2026-12-25"].fc-daygrid-day').click({ button: 'right' })
  await page.waitForSelector('#dayContextMenu:not([hidden])')
  assert.ok((await loc('#dayContextMenu').innerText()).includes('每月发薪日'))
  await page.keyboard.press('Escape')
  await page.waitForSelector('#dayContextMenu', { state: 'hidden' })

  if(process.env.CAL_SHOT) await page.screenshot({path:process.env.CAL_SHOT})

  // 280px 英文自动跟随（英文显示名 Orca Calendar）+ 单排跳转输入零溢出 + 深色模式
  await page.evaluate(() => { window.orca.locale = 'en-US'; window.dispatchEvent(new Event('focus')) })
  await page.waitForFunction(() => document.documentElement.lang === 'en')
  assert.equal(await page.title(), 'Orca Calendar')
  assert.equal(await loc('.cal-app').getAttribute('aria-label'), 'Orca Calendar')
  assert.equal(await loc('#todayBtn').innerText(), 'Today')
  await page.setViewportSize({width:280,height:860})
  await page.waitForTimeout(120)
  await click('#ymTrigger')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  if(process.env.CAL_SHOT) await page.screenshot({path:process.env.CAL_SHOT.replace('.png','-en-jump-280.png')})
  await page.keyboard.press('Escape')

  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({width:340,height:860})
  await page.evaluate(() => { window.orca.locale = 'zh-CN'; window.dispatchEvent(new Event('focus')) })
  await page.waitForFunction(() => document.documentElement.lang === 'zh-CN')
  await click('#nextMonth'); await assertNoEventOverlap(page, '2027-01 dark')
  if(process.env.CAL_SHOT) await page.screenshot({path:process.env.CAL_SHOT.replace('.png','-dark-multiday.png')})
  await page.emulateMedia({ colorScheme: 'light' })

  assert.deepEqual(errors, [])
  console.log('PASS: 0.11.1 English display name unified to Orca Calendar (zh kept as 日历) with all 0.11.0 layout & functionality preserved.')
  await page.close()
  await context.close()
} finally {
  await browser.close()
  assert.equal(browser.isConnected(), false)
  console.log('Test browser disconnected.')
}
