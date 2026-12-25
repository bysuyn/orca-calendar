/* Orca 日历面板 0.11.0：FullCalendar 月视图 + lunar-javascript 农历。
 * 按天无事件放大居中、最多 3 排事件/天 + 不增高 +N 角标与弹窗、全部分类可删、保存键右上角。 */
;(function () {
  'use strict'

  var ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/
  var LUNAR_CACHE = new Map()

  var events = []
  var imported = []
  var categoryColors = new Map()
  const {t,tr,msg} = CalLang
  var recentStart = offset(todayIso(), -3)
  var recentMode = 'rolling'
  var selectedIso = todayIso()
  var calendar = null
  var pendingSelectIso = null
  var jumpOpen = false
  var ctxOpen = false
  var moreOpenIso = ''
  var cellDecorateRaf = 0

  function offset(iso, n) {
    var d = parseIso(iso)
    d.setDate(d.getDate() + n)
    return localIso(d)
  }

  function recentEnd() {
    if (recentMode === 'month') {
      var d = parseIso(recentStart)
      return localIso(new Date(d.getFullYear(), d.getMonth() + 1, 1))
    }
    return offset(recentStart, 31)
  }

  function shortMd(iso) {
    var d = parseIso(iso)
    return (d.getMonth() + 1) + '/' + d.getDate()
  }

  function range(lo, hi) {
    return events.filter(e => e.date < hi && (e.last || e.date) >= lo)
      .concat(CalendarIcs.expand(imported, lo, hi))
      .sort((a,b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''))
  }

  function rowTitle(e) {
    return [e.time, e.untitled ? tr('无标题') : e.title, e.category,
      e.source && (e.tag === '手动' ? (e.source==='Google Calendar'?e.source:tr('手动')) : 'ICS · ' + e.source)].filter(Boolean).join(' · ')
  }

  function resolveEventColor(e) {
    if (typeof e.color === 'string' && /^#[a-f0-9]{6}$/i.test(e.color)) return e.color.toLowerCase()
    if (e.category && categoryColors.has(e.category)) return categoryColors.get(e.category)
    return ''
  }

  function byId(id) { return document.getElementById(id) }
  function pad(value) { return String(value).padStart(2, '0') }
  function localIso(date) { return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) }
  function todayIso() { return localIso(new Date()) }

  function beijingTodayIso() {
    try {
      var parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(new Date())
      var map = {}
      for (var i = 0; i < parts.length; i += 1) map[parts[i].type] = parts[i].value
      var iso = map.year + '-' + map.month + '-' + map.day
      if (isIsoDate(iso)) return iso
    } catch (_) {}
    return todayIso()
  }

  function parseIso(iso) {
    var match = ISO_RE.exec(iso)
    if (!match) return new Date()
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  }

  function isIsoDate(value) {
    var match = ISO_RE.exec(value)
    if (!match) return false
    var year = Number(match[1]), month = Number(match[2]), day = Number(match[3])
    var date = new Date(year, month - 1, day)
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
  }

  function tagClass(tag) {
    if (tag === '生日') return 'cal-ev-birthday'
    if (tag === '直播') return 'cal-ev-live'
    if (tag === '出行') return 'cal-ev-travel'
    if (tag === '游戏') return 'cal-ev-game'
    return 'cal-ev-other'
  }

  function contrastInk(hex) {
    var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '')
    if (!m) return '#ffffff'
    var lin = function (v) {
      var c = v / 255
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
    }
    var lum = 0.2126 * lin(parseInt(m[1], 16)) + 0.7152 * lin(parseInt(m[2], 16)) + 0.0722 * lin(parseInt(m[3], 16))
    return lum > 0.44 ? '#1f2937' : '#ffffff'
  }

  function sanitize(list) {
    var clean = []
    if (!Array.isArray(list)) return clean
    for (var i = 0; i < list.length; i += 1) {
      var item = list[i]
      if (!item || typeof item !== 'object') continue
      var date = typeof item.date === 'string' ? item.date : ''
      var title = typeof item.title === 'string' ? item.title.trim() : ''
      if (!isIsoDate(date) || !title) continue
      var tag = typeof item.tag === 'string' ? item.tag.trim() : ''
      var short = typeof item.short === 'string' ? item.short.trim() : ''
      var lastRaw = typeof item.last === 'string' ? item.last
        : typeof item.end === 'string' ? item.end
        : typeof item.endDate === 'string' ? item.endDate : ''
      var last = isIsoDate(lastRaw) && lastRaw > date ? lastRaw : ''
      var color = typeof item.color === 'string' && /^#[a-f0-9]{6}$/i.test(item.color) ? item.color.toLowerCase() : ''
      var row = { date: date, title: title, tag: tag, short: short }
      if (last) row.last = last
      if (color) row.color = color
      clean.push(row)
    }
    return clean
  }

  var SERIES_RE = /[（(]?\s*第\s*(\d+)\s*\/\s*(\d+)\s*天\s*[）)]?/
  function parseSeries(title) {
    var match = SERIES_RE.exec(title || '')
    if (!match) return null
    var base = (title.slice(0, match.index) + title.slice(match.index + match[0].length))
      .replace(/[\s（()）]+$/g, '').trim()
    if (!base) return null
    return { base: base, index: Number(match[1]), total: Number(match[2]) }
  }

  function shortForSeries(chain, base) {
    var prefixes = []
    for (var i = 0; i < chain.length; i += 1) {
      var s = chain[i].e.short || ''
      if (!s) return base
      prefixes.push(s.replace(/\s*\d+$/, ''))
    }
    var first = prefixes[0] || ''
    if (first && prefixes.every(function (v) { return v === first })) return first
    return base
  }

  function mergeMultiDay(list) {
    var groups = new Map(), out = []
    for (var i = 0; i < list.length; i += 1) {
      var item = list[i], series = parseSeries(item.title)
      if (!series || series.total < 2 || item.last) { out.push(item); continue }
      var key = series.base + '\u0000' + series.total + '\u0000' + (item.tag || '')
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push({ e: item, base: series.base, index: series.index, total: series.total })
    }
    groups.forEach(function (items) {
      items.sort(function (a, b) { return a.e.date.localeCompare(b.e.date) || a.index - b.index })
      var chain = []
      function flush() {
        if (!chain.length) return
        if (chain.length === 1) {
          out.push(chain[0].e)
        } else {
          var first = chain[0], last = chain[chain.length - 1]
          var mergedEvent = {
            date: first.e.date,
            last: last.e.date,
            title: first.base + '（第 ' + first.index + '–' + last.index + '/' + first.total + ' 天）',
            short: shortForSeries(chain, first.base),
            tag: first.e.tag,
            merged: true,
            occurrences: chain.map(function (x) { return x.e.date })
          }
          if (first.e.color) mergedEvent.color = first.e.color
          out.push(mergedEvent)
        }
        chain = []
      }
      for (var j = 0; j < items.length; j += 1) {
        var it = items[j]
        if (!chain.length) { chain.push(it); continue }
        var prev = chain[chain.length - 1]
        if (offset(prev.e.date, 1) === it.e.date && it.index === prev.index + 1) chain.push(it)
        else { flush(); chain.push(it) }
      }
      flush()
    })
    out.sort(function (a, b) { return a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || '') })
    return out
  }

  var SHORT_FESTIVAL = {
    '元旦节': '元旦', '圣诞节': '圣诞', '腊八节': '腊八', '端午节': '端午',
    '中秋节': '中秋', '国庆节': '国庆', '劳动节': '劳动', '元宵节': '元宵', '清明节': '清明'
  }

  function lunarOf(date) {
    var iso = localIso(date)
    var cached = LUNAR_CACHE.get(iso)
    if (cached) return cached

    var info
    try {
      var solar = Solar.fromYmd(date.getFullYear(), date.getMonth() + 1, date.getDate())
      var lunar = solar.getLunar()
      var jieQi = lunar.getJieQi ? lunar.getJieQi() || '' : ''
      var lunarFestivals = lunar.getFestivals ? lunar.getFestivals() : []
      var solarFestivals = solar.getFestivals ? solar.getFestivals() : []
      var day = lunar.getDay()
      var dayName = lunar.getDayInChinese()
      var monthName = lunar.getMonthInChinese()
      var text = dayName, fullText = dayName, special = false

      if (jieQi) {
        fullText = jieQi; text = jieQi; special = true
      } else if (lunarFestivals && lunarFestivals.length) {
        fullText = lunarFestivals[0]; text = SHORT_FESTIVAL[fullText] || fullText; special = true
      } else if (solarFestivals && solarFestivals.length) {
        fullText = solarFestivals[0]; text = SHORT_FESTIVAL[fullText] || fullText; special = true
      } else if (day === 1) {
        fullText = monthName + '月' + dayName; text = monthName + '月'
      }

      info = { text: text, fullText: fullText, special: special, lunar: lunar }
    } catch (error) {
      info = { text: '', fullText: '', special: false, lunar: null }
    }

    LUNAR_CACHE.set(iso, info)
    return info
  }

  function updateHeader(anchorDate) {
    var year = anchorDate.getFullYear()
    var month = anchorDate.getMonth()
    byId('ymLabel').textContent = t(year + '年' + (month + 1) + '月', anchorDate.toLocaleDateString('en-US',{year:'numeric',month:'short'}))

    var mid = new Date(year, month, 15)
    var lunar = lunarOf(mid).lunar
    byId('lunarYmLabel').textContent = lunar
      ? lunar.getYearInGanZhi() + '年 ' + lunar.getMonthInChinese() + '月'
      : t('农历 —','Lunar —')
    if (lunar && CalLang.current === 'en') byId('lunarYmLabel').textContent = 'Lunar ' + Math.abs(lunar.getMonth())
  }

  /* ---------- 单排紧凑「年 / 月 / 日」快速跳转 ---------- */

  function openJumpPopover() {
    closeContextMenu()
    closeMorePopover()
    var cur = calendar ? calendar.view.currentStart : new Date()
    byId('jumpYearInput').value = String(cur.getFullYear())
    byId('jumpMonthInput').value = ''
    byId('jumpDayInput').value = ''
    msg('jumpError', () => '')
    jumpOpen = true
    byId('jumpPopover').hidden = false
    byId('ymTrigger').setAttribute('aria-expanded', 'true')
    byId('jumpYearInput').focus()
    byId('jumpYearInput').select()
  }

  function closeJumpPopover() {
    if (!jumpOpen) return
    jumpOpen = false
    byId('jumpPopover').hidden = true
    byId('ymTrigger').setAttribute('aria-expanded', 'false')
    msg('jumpError', () => '')
  }

  function toggleJumpPopover() {
    if (jumpOpen) closeJumpPopover()
    else openJumpPopover()
  }

  function submitJump(e) {
    if (e) e.preventDefault()
    var cur = calendar ? calendar.view.currentStart : new Date()
    var rawY = byId('jumpYearInput').value.trim()
    var rawM = byId('jumpMonthInput').value.trim()
    var rawD = byId('jumpDayInput').value.trim()

    if (!rawY && !rawM && !rawD) {
      msg('jumpError', () => tr('请输入有效日期'))
      return
    }
    var y = rawY ? Number(rawY) : cur.getFullYear()
    var m = rawM ? Number(rawM) : 1
    var d = rawD ? Number(rawD) : 1
    if (!Number.isInteger(y) || y < 1900 || y > 2199 ||
        !Number.isInteger(m) || m < 1 || m > 12 ||
        !Number.isInteger(d) || d < 1 || d > 31) {
      msg('jumpError', () => tr('请输入有效日期'))
      return
    }
    var iso = String(y).padStart(4, '0') + '-' + pad(m) + '-' + pad(d)
    if (!isIsoDate(iso)) {
      msg('jumpError', () => tr('请输入有效日期'))
      return
    }
    closeJumpPopover()
    goToDate(iso)
  }

  /* ---------- 日历格子右键快捷菜单（新增事项 + 安全编辑入口） ---------- */

  function closeContextMenu() {
    if (!ctxOpen) return
    ctxOpen = false
    var menu = byId('dayContextMenu')
    if (menu) {
      menu.hidden = true
      menu.replaceChildren()
    }
  }

  function openContextMenu(iso, clientX, clientY) {
    if (!isIsoDate(iso)) return
    closeJumpPopover()
    closeMorePopover()
    var menu = byId('dayContextMenu')
    menu.replaceChildren()

    var d = parseIso(iso)
    var header = document.createElement('div')
    header.className = 'cal-ctx-date'
    header.textContent = t(d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日',
      d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }))
    menu.appendChild(header)

    var addBtn = document.createElement('button')
    addBtn.type = 'button'
    addBtn.id = 'ctxNewEventBtn'
    addBtn.className = 'cal-ctx-item cal-ctx-item-primary'
    addBtn.setAttribute('role', 'menuitem')
    addBtn.textContent = tr('＋ 新增事项')
    addBtn.onclick = function () {
      closeContextMenu()
      selectDay(iso)
      void desk.openEditor(null, iso)
    }
    menu.appendChild(addBtn)

    // 该日已有手动事项提供安全「编辑」入口（不提供一键删除以防误触）
    var dayManual = CalendarIcs.expand(imported, iso, offset(iso, 1)).filter(function (ev) {
      return ev.kind === 'manual' && ev.uid
    })
    if (dayManual.length) {
      var sep = document.createElement('div')
      sep.className = 'cal-ctx-sep'
      menu.appendChild(sep)
      var limit = Math.min(dayManual.length, 3)
      for (var i = 0; i < limit; i += 1) {
        var ev = dayManual[i]
        var editBtn = document.createElement('button')
        editBtn.type = 'button'
        editBtn.className = 'cal-ctx-item'
        editBtn.setAttribute('role', 'menuitem')
        var lbl = document.createElement('span')
        lbl.className = 'cal-ctx-item-label'
        lbl.textContent = '✎ ' + (ev.untitled ? tr('无标题') : ev.title)
        editBtn.appendChild(lbl)
        editBtn.onclick = (function (uid) {
          return function () {
            closeContextMenu()
            void desk.openEditor(uid)
          }
        })(ev.uid)
        menu.appendChild(editBtn)
      }
    }

    menu.hidden = false
    ctxOpen = true
    var rect = menu.getBoundingClientRect()
    var x = Math.min(Math.max(8, clientX), Math.max(8, window.innerWidth - rect.width - 8))
    var y = Math.min(Math.max(8, clientY), Math.max(8, window.innerHeight - rect.height - 8))
    menu.style.left = Math.round(x) + 'px'
    menu.style.top = Math.round(y) + 'px'
  }

  /* ---------- 点击「+N」角标弹出当天全部事件紧凑卡片 ---------- */

  function closeMorePopover() {
    if (!moreOpenIso) return
    moreOpenIso = ''
    var pop = byId('dayMorePopover')
    if (pop) {
      pop.hidden = true
      pop.replaceChildren()
    }
  }

  function openDayMorePopover(iso, anchorEl) {
    if (!isIsoDate(iso)) return
    if (moreOpenIso === iso) {
      closeMorePopover()
      return
    }
    closeJumpPopover()
    closeContextMenu()
    var pop = byId('dayMorePopover')
    if (!pop) return
    pop.replaceChildren()

    var dayEvents = range(iso, offset(iso, 1))
    var d = parseIso(iso)

    var head = document.createElement('div')
    head.className = 'cal-more-pop-head'
    var title = document.createElement('strong')
    title.textContent = t(
      (d.getMonth() + 1) + '月' + d.getDate() + '日 · ' + dayEvents.length + ' 项',
      d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' · ' + dayEvents.length
    )
    var closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'cal-mini-close'
    closeBtn.textContent = '×'
    closeBtn.setAttribute('aria-label', tr('关闭'))
    closeBtn.onclick = closeMorePopover
    head.append(title, closeBtn)
    pop.append(head)

    var list = document.createElement('div')
    list.className = 'cal-more-pop-list'
    for (var i = 0; i < dayEvents.length; i += 1) {
      var ev = dayEvents[i]
      var row = document.createElement('div')
      row.className = 'cal-more-pop-row'

      var dot = document.createElement('span')
      dot.className = 'cal-dot ' + tagClass(ev.tag)
      var resolvedColor = resolveEventColor(ev)
      if (resolvedColor) dot.style.backgroundColor = resolvedColor
      row.append(dot)

      var txt = document.createElement('span')
      txt.className = 'cal-more-pop-title'
      txt.textContent = rowTitle(ev)
      row.append(txt)

      if (ev.kind === 'manual' && ev.uid) {
        var editBtn = document.createElement('button')
        editBtn.type = 'button'
        editBtn.className = 'cal-edit'
        editBtn.textContent = '✎'
        editBtn.title = tr('编辑事件')
        editBtn.setAttribute('aria-label', tr('编辑事件'))
        editBtn.onclick = (function (uid) {
          return function (e) {
            e.stopPropagation()
            closeMorePopover()
            void desk.openEditor(uid)
          }
        })(ev.uid)
        row.append(editBtn)
      }
      list.append(row)
    }
    pop.append(list)

    pop.hidden = false
    moreOpenIso = iso
    var ar = anchorEl ? anchorEl.getBoundingClientRect() : { left: 16, right: 16, top: 80, bottom: 100 }
    var pr = pop.getBoundingClientRect()
    var x = Math.min(Math.max(8, ar.left - pr.width / 2 + 12), Math.max(8, window.innerWidth - pr.width - 8))
    var y = ar.bottom + 6
    if (y + pr.height > window.innerHeight - 8) y = Math.max(8, ar.top - pr.height - 6)
    pop.style.left = Math.round(x) + 'px'
    pop.style.top = Math.round(y) + 'px'
  }

  function goToDate(iso) {
    if (!isIsoDate(iso)) return
    if (desk && typeof desk.closeMode === 'function') desk.closeMode()
    pendingSelectIso = iso
    calendar.gotoDate(parseIso(iso))
    if (pendingSelectIso) {
      pendingSelectIso = null
      selectDay(iso)
    }
  }

  function isVisible(iso, view) {
    if (!view || !view.activeStart || !view.activeEnd) return true
    var date = parseIso(iso)
    return date >= view.activeStart && date < view.activeEnd
  }

  function shiftMonth(delta) {
    closeJumpPopover()
    closeContextMenu()
    closeMorePopover()
    var current = calendar.getDate()
    var target = new Date(current.getFullYear(), current.getMonth() + delta, 1)
    pendingSelectIso = localIso(target)
    calendar.gotoDate(target)
  }

  const solarTerms = Object.fromEntries('小寒 大寒 立春 雨水 惊蛰 春分 清明 谷雨 立夏 小满 芒种 夏至 小暑 大暑 立秋 处暑 白露 秋分 寒露 霜降 立冬 小雪 大雪 冬至'.split(' ').map((s,i)=>[s,
    ['Minor cold','Major cold','Spring begins','Rain water','Insects wake','Spring equinox','Qingming','Grain rain','Summer begins','Grain buds','Grain in ear','Summer solstice','Minor heat','Major heat','Autumn begins','End of heat','White dew','Autumn equinox','Cold dew','First frost','Winter begins','Minor snow','Major snow','Winter solstice'][i]]))
  const festivals = {
    '圣诞节':'Christmas','圣诞':'Christmas','平安夜':'Xmas Eve','元旦节':'New Year','元旦':'New Year',
    '春节':'Spring Fest','中秋节':'Mid-Autumn','中秋':'Mid-Autumn','端午节':'Dragon Boat','端午':'Dragon Boat',
    '国庆节':'National Day','国庆':'National Day','劳动节':'Labour Day','劳动':'Labour Day',
    '元宵节':'Lantern Fest','元宵':'Lantern Fest','腊八节':'Laba','腊八':'Laba','除夕':'NYE'
  }
  function englishLunar(info) {
    return solarTerms[info.fullText || info.text] || festivals[info.fullText || info.text] || (info.special ? 'Fest' : 'L' + info.lunar.getDay())
  }

  function decorateCell(cellEl, date) {
    var top = cellEl.querySelector('.fc-daygrid-day-number')
    if (!top) return
    var info = lunarOf(date)
    var number = top.querySelector('.cal-daynum')
    if (!number) return
    number.textContent = String(date.getDate())
    var lunarEl = top.querySelector('.cal-lunar')
    if (lunarEl) {
      lunarEl.textContent = t(info.text, info.lunar ? englishLunar(info) : '')
      lunarEl.classList.toggle('cal-lunar-special', !!info.special)
    }
    if (info.lunar) {
      cellEl.title = t('农历' + info.lunar.getMonthInChinese() + '月' + info.lunar.getDayInChinese() + (info.special ? ' · ' + info.fullText : ''),
        'Lunar ' + info.lunar.getMonth() + '/' + info.lunar.getDay() + (info.special ? ' · ' + englishLunar(info) : ''))
    }
  }

  function decorateAll() {
    var root = byId('calendar')
    if (!root) return
    var cells = root.querySelectorAll('.fc-daygrid-day[data-date]')
    for (var i = 0; i < cells.length; i += 1) {
      decorateCell(cells[i], parseIso(cells[i].getAttribute('data-date')))
    }
    scheduleCellDecorate()
  }

  function computeBusyDays() {
    var busy = new Set()
    if (!calendar || !calendar.view || !calendar.view.activeStart || !calendar.view.activeEnd) return busy
    var lo = localIso(calendar.view.activeStart)
    var hi = localIso(calendar.view.activeEnd)
    var list = range(lo, hi)
    for (var i = 0; i < list.length; i += 1) {
      var ev = list[i]
      var cur = ev.date < lo ? lo : ev.date
      var end = ev.last || ev.date
      var maxEnd = offset(hi, -1)
      if (end > maxEnd) end = maxEnd
      var guard = 0
      while (cur <= end && guard < 62) {
        busy.add(cur)
        cur = offset(cur, 1)
        guard += 1
      }
    }
    return busy
  }

  function decorateCalendarCells() {
    var root = byId('calendar')
    if (!root) return
    var busyDays = computeBusyDays()
    var cells = root.querySelectorAll('.fc-daygrid-day[data-date]')
    for (var i = 0; i < cells.length; i += 1) {
      var cell = cells[i]
      var iso = cell.getAttribute('data-date')
      var isEmpty = !busyDays.has(iso)
      cell.classList.toggle('cal-day-empty', isEmpty)

      var top = cell.querySelector('.fc-daygrid-day-top')
      var moreLink = cell.querySelector('.fc-daygrid-day-bottom .fc-daygrid-more-link')
      var moreText = moreLink ? moreLink.textContent.trim() : ''
      var existingBadge = top ? top.querySelector('.cal-more-badge') : null

      if (moreText && top) {
        cell.classList.add('cal-has-more')
        if (!existingBadge) {
          existingBadge = document.createElement('button')
          existingBadge.type = 'button'
          existingBadge.className = 'cal-more-badge'
          existingBadge.setAttribute('aria-label', tr('当天全部事件'))
          existingBadge.addEventListener('pointerdown', function (e) { e.stopPropagation() })
          existingBadge.addEventListener('mousedown', function (e) { e.stopPropagation() })
          existingBadge.addEventListener('click', function (e) {
            e.preventDefault()
            e.stopPropagation()
            var targetIso = e.currentTarget.dataset.date
            if (!targetIso) return
            selectDay(targetIso)
            openDayMorePopover(targetIso, e.currentTarget)
          })
          top.appendChild(existingBadge)
        }
        existingBadge.dataset.date = iso
        existingBadge.textContent = moreText
        existingBadge.title = tr('当天全部事件')
      } else {
        cell.classList.remove('cal-has-more')
        if (existingBadge) existingBadge.remove()
      }
    }
  }

  function scheduleCellDecorate() {
    decorateCalendarCells()
    if (cellDecorateRaf) cancelAnimationFrame(cellDecorateRaf)
    cellDecorateRaf = requestAnimationFrame(function () {
      cellDecorateRaf = 0
      decorateCalendarCells()
    })
  }

  function selectDay(iso) {
    if (!isIsoDate(iso)) return
    selectedIso = iso
    var root = byId('calendar')
    var previous = root.querySelectorAll('.fc-daygrid-day.cal-selected')
    for (var i = 0; i < previous.length; i += 1) previous[i].classList.remove('cal-selected')
    var cell = root.querySelector('.fc-daygrid-day[data-date="' + iso + '"]')
    if (cell) cell.classList.add('cal-selected')
    if (iso < recentStart || iso >= recentEnd()) {
      recentStart = iso
      recentMode = 'rolling'
    }
    renderAll()
    highlightAll(iso, true)
  }

  function renderAll() {
    var box = byId('allList')
    if (!box) return
    var count = byId('allCount')
    var end = recentEnd()
    var sorted = range(recentStart, end)
    box.dataset.start = recentStart
    box.dataset.end = offset(end, -1)
    if (count) {
      count.textContent = shortMd(recentStart) + '–' + shortMd(offset(end, -1)) + ' · ' + sorted.length + t(' 项', '')
    }
    box.textContent = ''

    if (!sorted.length) {
      var empty = document.createElement('div')
      empty.className = 'cal-empty-state'
      empty.textContent = tr('这段时间无事项')
      box.appendChild(empty)
      return
    }

    for (var i = 0; i < sorted.length; i += 1) {
      var event = sorted[i]
      var date = parseIso(event.date)
      var row = document.createElement('div')
      row.className = 'cal-all-row'
      row.setAttribute('data-date', event.date)
      row.setAttribute('data-last', event.last || event.date)
      var fullHeading = rowTitle(event)
      row.title = event.notes ? fullHeading + '\n' + event.notes : fullHeading

      var dot = document.createElement('span')
      dot.className = 'cal-dot ' + tagClass(event.tag)
      var resolvedColor = resolveEventColor(event)
      if (resolvedColor) dot.style.backgroundColor = resolvedColor
      row.appendChild(dot)

      var when = document.createElement('span')
      when.className = 'cal-all-date'
      when.textContent = date.getMonth() + 1 + '/' + date.getDate()
      row.appendChild(when)

      var content = document.createElement('div')
      content.className = 'cal-all-content'

      var label = document.createElement('span')
      label.className = 'cal-all-title'
      label.textContent = fullHeading
      content.appendChild(label)

      if (event.notes) {
        var notesEl = document.createElement('span')
        notesEl.className = 'cal-all-notes'
        notesEl.textContent = event.notes
        content.appendChild(notesEl)
      }

      row.appendChild(content)

      if (event.kind === 'manual') {
        const edit = document.createElement('button')
        edit.className = 'cal-edit'
        edit.textContent = '✎'
        edit.title = tr('编辑事件')
        edit.setAttribute('aria-label', tr('编辑事件'))
        const uid = event.uid
        edit.onclick = e => { e.stopPropagation(); void desk.openEditor(uid) }
        row.append(edit)
      }

      row.addEventListener('click', function (iso) {
        return function () {
          calendar.gotoDate(parseIso(iso))
          selectDay(iso)
        }
      }(event.date))

      box.appendChild(row)
    }

    highlightAll(selectedIso)
  }

  function highlightAll(iso, scroll) {
    var rows = byId('allList') ? byId('allList').querySelectorAll('.cal-all-row') : []
    for (var i = 0; i < rows.length; i += 1) {
      var active = rows[i].dataset.date <= iso && iso <= rows[i].dataset.last
      rows[i].classList.toggle('cal-all-active', active)
      if (active && scroll) {
        var body = document.querySelector('.cal-body')
        if (body) {
          var rowRect = rows[i].getBoundingClientRect()
          var bodyRect = body.getBoundingClientRect()
          if (rowRect.top < bodyRect.top + 32 || rowRect.bottom > bodyRect.bottom) {
            body.scrollTop += rowRect.top - bodyRect.top - 38
          }
        }
        scroll = false
      }
    }
  }

  function applyEvents() {
    if (!calendar) return
    calendar.refetchEvents()
  }

  function gridLabelFor(event) {
    if (event.subtitle && event.subtitle.trim()) return event.subtitle.trim()
    if (event.short && event.short.trim()) return event.short.trim()
    return event.untitled ? tr('无标题') : event.title
  }

  function monthSource(info, success) {
    var mapped = range(localIso(info.start), localIso(info.end)).map(function (event, index) {
      var last = event.last || event.date
      var multi = last !== event.date
      var resolvedColor = resolveEventColor(event)
      return {
        id: 'ev-' + index,
        start: event.date,
        end: offset(last, 1),
        allDay: true,
        title: gridLabelFor(event),
        extendedProps: {
          tag: event.tag,
          fullTitle: event.notes ? rowTitle(event) + '\n' + event.notes : rowTitle(event),
          date: event.date,
          last: last,
          resolvedColor: resolvedColor
        },
        backgroundColor: resolvedColor || undefined,
        borderColor: resolvedColor || undefined,
        textColor: resolvedColor ? contrastInk(resolvedColor) : undefined,
        classNames: multi ? ['cal-ev', tagClass(event.tag), 'cal-ev-multi'] : ['cal-ev', tagClass(event.tag)]
      }
    })
    success(mapped)
  }

  async function loadEvents() {
    try {
      var orca = window.orca
      if (orca && orca.host && typeof orca.host.has === 'function' && orca.host.has('plugin.request')) {
        var answer = await orca.host.call('plugin.request', { name: 'calendar.events' })
        var output = answer && answer.output ? answer.output : answer
        if (output && Array.isArray(output.events)) {
          return { list: output.events, source: 'live' }
        }
      }
    } catch (error) {
      console.warn('[日历] plugin.request 失败，改用插件内副本', error)
    }

    try {
      var response = await fetch('events.json?ts=' + Date.now(), { cache: 'no-store' })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      var data = await response.json()
      if (data && Array.isArray(data.events)) {
        return { list: data.events, source: 'seed' }
      }
    } catch (error) {
      console.warn('[日历] 插件内副本也读不到', error)
    }

    return null
  }

  async function request(name, input) {
    if (!window.orca || !window.orca.host) throw new Error('未连接插件存储')
    const ans = await window.orca.host.call('plugin.request', input === undefined ? { name } : { name, input })
    return ans && ans.output !== undefined ? ans.output : ans
  }

  async function loadCategoryColors() {
    try {
      const res = await request('calendar.categories')
      categoryColors = new Map()
      if (res && Array.isArray(res.categories)) {
        for (const item of res.categories) {
          if (item && typeof item.name === 'string' && typeof item.color === 'string' && /^#[a-f0-9]{6}$/i.test(item.color)) {
            categoryColors.set(item.name.trim(), item.color.toLowerCase())
          }
        }
      }
    } catch (_) {}
  }

  function redraw() {
    applyEvents()
    decorateAll()
    renderAll()
  }

  async function refresh() {
    var errorBar = byId('loadErrorBar')
    if (errorBar) errorBar.hidden = true

    var result = await loadEvents()
    if (!result) {
      if (errorBar) {
        byId('loadErrorText').textContent = tr('读取失败')
        errorBar.hidden = false
      }
      return
    }
    events = mergeMultiDay(sanitize(result.list))
    await loadCategoryColors()
    try {
      const saved = await request('calendar.imports')
      if (!Array.isArray(saved.records)) throw new Error('导入数据格式异常')
      imported = saved.records
      msg('importStatus',()=>'')
    } catch (e) {
      msg('importStatus',()=>tr('未能读取导入记录，本地原事项仍可查看。'))
    }
    redraw()
  }

  function buildCalendar() {
    calendar = new FullCalendar.Calendar(byId('calendar'), {
      initialView: 'dayGridMonth',
      locale: CalLang.current === 'en' ? 'en' : 'zh-cn',
      headerToolbar: false,
      footerToolbar: false,
      height: 'auto',
      contentHeight: 'auto',
      expandRows: false,
      windowResizeDelay: 0,
      firstDay: 1,
      fixedWeekCount: false,
      showNonCurrentDates: true,
      dayMaxEvents: 3,
      eventOrder: 'start,-duration,allDay,title',
      dayHeaderFormat: { weekday: 'narrow' },
      navLinks: false,
      editable: false,
      selectable: false,
      displayEventTime: false,
      displayEventEnd: false,
      dayCellContent: function (arg, h) {
        const info = lunarOf(arg.date)
        return [h('span',{className:'cal-daynum'},String(arg.date.getDate())),
          h('span',{className:'cal-lunar' + (info.special ? ' cal-lunar-special' : '')},t(info.text, info.lunar ? englishLunar(info) : ''))]
      },
      eventDisplay: 'block',
      events: monthSource,
      dateClick: function (info) {
        closeJumpPopover()
        closeContextMenu()
        closeMorePopover()
        selectDay(info.dateStr)
      },
      eventClick: function (info) {
        info.jsEvent.preventDefault()
        closeJumpPopover()
        closeContextMenu()
        closeMorePopover()
        if (info.event.start) selectDay(localIso(info.event.start))
      },
      dayCellDidMount: function (arg) {
        decorateCell(arg.el, arg.date)
      },
      datesSet: function (info) {
        const ym = localIso(info.view.currentStart).slice(0, 7)
        if (calendar && calendar._recentMonth && calendar._recentMonth !== ym) {
          recentStart = ym + '-01'
          recentMode = 'month'
        }
        if (calendar) calendar._recentMonth = ym
        updateHeader(info.view.currentStart)
        decorateAll()
        if (pendingSelectIso) {
          var iso = pendingSelectIso
          pendingSelectIso = null
          selectDay(iso)
        } else if (!isVisible(selectedIso, info.view)) {
          selectDay(localIso(info.view.currentStart))
        }
        renderAll()
      },
      eventClassNames: function (arg) {
        return ['cal-ev', tagClass(arg.event.extendedProps.tag)]
      },
      eventDidMount: function (arg) {
        var props = arg.event.extendedProps || {}
        arg.el.title = props.fullTitle
        if (props.date) arg.el.dataset.calStart = props.date
        if (props.last) arg.el.dataset.calEnd = props.last
        if (props.resolvedColor) {
          arg.el.style.backgroundColor = props.resolvedColor
          arg.el.style.color = contrastInk(props.resolvedColor)
        }
        scheduleCellDecorate()
      },
      eventsSet: function () {
        scheduleCellDecorate()
      },
      moreLinkContent: function (arg) {
        return '+' + arg.num
      }
    })
    calendar.render()

    // 右键任意日期格弹出「新增事项」快捷菜单
    byId('calendar').addEventListener('contextmenu', function (event) {
      var cell = event.target && event.target.closest ? event.target.closest('.fc-daygrid-day[data-date]') : null
      if (!cell) return
      var iso = cell.getAttribute('data-date')
      if (!isIsoDate(iso)) return
      event.preventDefault()
      event.stopPropagation()
      openContextMenu(iso, event.clientX, event.clientY)
    })

    if (typeof ResizeObserver === 'function') {
      var resizeRaf = 0
      var calEl = byId('calendar')
      var lastWidth = Math.round(calEl.getBoundingClientRect().width)
      var observer = new ResizeObserver(function (entries) {
        var nextWidth = entries && entries[0]
          ? Math.round(entries[0].contentRect.width)
          : Math.round(calEl.getBoundingClientRect().width)
        if (!nextWidth || nextWidth === lastWidth) return
        lastWidth = nextWidth
        if (resizeRaf) return
        resizeRaf = requestAnimationFrame(function () {
          resizeRaf = 0
          if (calendar) calendar.updateSize()
        })
      })
      observer.observe(calEl)
    }
  }

  function syncLanguage(force) {
    const lang = CalLang.resolve()
    if (!force && CalLang.current === lang) return
    CalLang.apply(lang)
    if (calendar) {
      calendar.setOption('locale', lang === 'en' ? 'en' : 'zh-cn')
      updateHeader(calendar.view.currentStart)
      redraw()
    }
    if (desk && typeof desk.onLanguageChange === 'function') desk.onLanguageChange()
  }

  function setRecent(iso, modeName) {
    if (!isIsoDate(iso)) return
    recentStart = iso
    recentMode = modeName || 'rolling'
    renderAll()
  }

  async function init() {
    CalLang.capture()
    syncLanguage(true)
    window.addEventListener('focus',()=>syncLanguage(false))
    document.addEventListener('visibilitychange',()=>{if (!document.hidden) syncLanguage(false)})
    const poll = setInterval(()=>{if (!document.hidden) syncLanguage(false)},1500)
    window.addEventListener('pagehide',()=>clearInterval(poll),{once:true})

    buildCalendar()
    desk = CalendarDesk({
      byId, t, tr, msg, request, refresh,
      date: () => selectedIso,
      today: beijingTodayIso,
      go: goToDate,
      layout: () => calendar.updateSize(),
      closeJump: closeJumpPopover,
      closeCtx: closeContextMenu,
      closeMore: closeMorePopover
    })

    byId('prevMonth').addEventListener('click', function () { shiftMonth(-1) })
    byId('nextMonth').addEventListener('click', function () { shiftMonth(1) })
    byId('ymTrigger').addEventListener('click', toggleJumpPopover)
    byId('jumpPopover').addEventListener('submit', submitJump)
    for (const id of ['jumpYearInput', 'jumpMonthInput', 'jumpDayInput']) {
      byId(id).addEventListener('input', () => msg('jumpError', () => ''))
    }

    document.addEventListener('mousedown', function (e) {
      if (ctxOpen && !byId('dayContextMenu').contains(e.target)) closeContextMenu()
      if (moreOpenIso && !byId('dayMorePopover').contains(e.target) && !(e.target && e.target.closest && e.target.closest('.cal-more-badge'))) {
        closeMorePopover()
      }
    })
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (ctxOpen) closeContextMenu()
        if (jumpOpen) closeJumpPopover()
        if (moreOpenIso) closeMorePopover()
      }
    })
    document.querySelector('.cal-body').addEventListener('scroll', function () {
      closeContextMenu()
      closeMorePopover()
    }, { passive: true })

    byId('todayBtn').addEventListener('click', function () {
      closeJumpPopover()
      closeContextMenu()
      closeMorePopover()
      var today = todayIso()
      setRecent(offset(today, -3), 'rolling')
      pendingSelectIso = today
      calendar.today()
      if (pendingSelectIso) {
        pendingSelectIso = null
        selectDay(today)
      }
      setRecent(offset(today, -3), 'rolling')
      highlightAll(today, true)
    })

    desk.bind()
    if (byId('retryLoadBtn')) {
      byId('retryLoadBtn').addEventListener('click', function () { void refresh() })
    }

    byId('calendar').addEventListener(
      'click',
      function (event) {
        var target = event.target
        var more = target && target.closest ? target.closest('.fc-daygrid-more-link') : null
        if (!more) return
        event.preventDefault()
        event.stopPropagation()
        closeJumpPopover()
        closeContextMenu()
        var cell = more.closest('.fc-daygrid-day[data-date]')
        if (cell) selectDay(cell.getAttribute('data-date'))
      },
      true
    )

    await refresh()
    selectDay(selectedIso)
  }

  let desk
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { void init() })
  } else {
    void init()
  }
})()
