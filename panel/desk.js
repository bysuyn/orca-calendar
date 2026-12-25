/* Compact editor with top-right Save, draft preservation on Back, deletable categories (including default) + safe fallback. */
function CalendarDesk({byId:$,t,tr,msg,request,refresh,date,go,layout,today,closeJump,closeCtx,closeMore}) {
  const DT=luxon.DateTime
  const BEIJING='Asia/Shanghai'
  const PRESET_COLORS=['#4684d5','#14b8a6','#22c55e','#eab308','#f97316','#ef4444','#e11d48','#a855f7','#6366f1','#64748b']
  const DEFAULT_COLOR='#4684d5'
  const UNCATEGORIZED_COLOR='#64748b'
  const TIME_RE=/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/
  let editing=null, revision=null, busy=false, currentMode=''
  let lastRecords=[], savedCategories=[], categoryOptions=[], categoryOpen=false
  let defaultCategoryDeleted=false
  let newCatColor=DEFAULT_COLOR
  let pendingDeleteForm=null
  let createDraft=null
  const editDrafts=new Map()

  function defaultCategoryName() { return t('工作', 'Work') }
  function isDefaultCategory(name) { return name === '工作' || name === 'Work' }
  function uncategorizedLabel() { return tr('未分类') }
  function isIsoDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false
    const d = DT.fromISO(value, { zone: 'utc' })
    return d.isValid && d.toISODate() === value
  }
  function normalizeHex(value) {
    let v = String(value || '').trim()
    if (/^[0-9a-f]{6}$/i.test(v)) v = '#' + v
    return /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : ''
  }
  function beijingTodayIso() {
    if (typeof today === 'function') {
      const v = today()
      if (isIsoDate(v)) return v
    }
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: BEIJING, year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(new Date())
      const map = {}
      for (const p of parts) map[p.type] = p.value
      const iso = map.year + '-' + map.month + '-' + map.day
      if (isIsoDate(iso)) return iso
    } catch (_) {}
    return DT.local().toISODate()
  }
  function dayStart(iso) {
    const d = DT.fromISO(iso, { zone: 'utc' })
    return d.isValid ? d.startOf('day') : null
  }
  function recordStart(r) {
    if (r.start.day) return dayStart(r.start.value)
    return DT.fromISO(r.start.value, { zone: r.start.zone || 'utc' }).setZone(BEIJING)
  }

  /** 10 颗糖果预设圆点 + 第 11 颗彩虹自定义色卡（无十六进制与“自定义”文案）。 */
  function buildSwatchPicker() {
    const wrap = $('newCategorySwatches')
    if (!wrap) return
    wrap.replaceChildren()
    for (const hex of PRESET_COLORS) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'cal-swatch'
      btn.dataset.color = hex
      btn.style.backgroundColor = hex
      btn.setAttribute('role', 'radio')
      btn.setAttribute('aria-checked', 'false')
      btn.title = t('预设颜色', 'Preset color')
      btn.setAttribute('aria-label', t('预设颜色', 'Preset color'))
      btn.addEventListener('click', () => setFormNewCatColor(hex))
      wrap.append(btn)
    }
    const rainbow = document.createElement('label')
    rainbow.className = 'cal-swatch-rainbow'
    rainbow.title = t('自定义颜色', 'Custom color')
    rainbow.setAttribute('aria-label', t('自定义颜色', 'Custom color'))

    const center = document.createElement('span')
    center.className = 'cal-rainbow-center'
    rainbow.append(center)

    const picker = document.createElement('input')
    picker.type = 'color'
    picker.id = 'newCategoryColor'
    picker.className = 'cal-rainbow-input'
    picker.value = newCatColor
    picker.setAttribute('aria-label', t('自定义颜色', 'Custom color'))
    const onPick = e => {
      const hex = normalizeHex(e.target.value)
      if (hex) setFormNewCatColor(hex)
    }
    picker.addEventListener('input', onPick)
    picker.addEventListener('change', onPick)
    rainbow.append(picker)
    wrap.append(rainbow)
    syncSwatchPicker(newCatColor)
  }

  function syncSwatchPicker(hex) {
    const wrap = $('newCategorySwatches')
    if (!wrap) return
    const norm = normalizeHex(hex) || DEFAULT_COLOR
    const isPreset = PRESET_COLORS.includes(norm)
    for (const child of wrap.children) {
      if (child.classList.contains('cal-swatch')) {
        child.setAttribute('aria-checked', child.dataset.color === norm ? 'true' : 'false')
      } else if (child.classList.contains('cal-swatch-rainbow')) {
        child.classList.toggle('is-custom-active', !isPreset)
        const center = child.querySelector('.cal-rainbow-center')
        if (center) center.style.backgroundColor = norm
      }
    }
    const picker = $('newCategoryColor')
    if (picker) picker.value = norm
  }

  function setFormNewCatColor(hex) {
    newCatColor = normalizeHex(hex) || DEFAULT_COLOR
    syncSwatchPicker(newCatColor)
    msg('newCategoryError', () => '')
  }

  function rebuildCategoryOptions() {
    const defName = defaultCategoryName()
    const byName = new Map()
    if (!defaultCategoryDeleted) {
      byName.set(defName, { name: defName, color: DEFAULT_COLOR, isDefault: true })
    }
    for (const r of lastRecords) {
      const name = typeof r.category === 'string' ? r.category.trim() : ''
      if (!name) continue
      if (isDefaultCategory(name) && defaultCategoryDeleted) continue
      const key = isDefaultCategory(name) ? defName : name
      const color = normalizeHex(r.color) || (byName.get(key)?.color) || DEFAULT_COLOR
      byName.set(key, { name: key, color, isDefault: isDefaultCategory(key) })
    }
    for (const item of savedCategories) {
      if (!item || typeof item.name !== 'string') continue
      const name = item.name.trim()
      const color = normalizeHex(item.color) || DEFAULT_COLOR
      if (!name) continue
      if (isDefaultCategory(name) && defaultCategoryDeleted) continue
      const key = isDefaultCategory(name) ? defName : name
      byName.set(key, { name: key, color, isDefault: isDefaultCategory(key) })
    }
    categoryOptions = [...byName.values()]
  }

  function findCategoryColor(name) {
    const target = String(name || '').trim()
    if (!target) return UNCATEGORIZED_COLOR
    const saved = savedCategories.find(x => x.name === target && normalizeHex(x.color))
    if (saved) return normalizeHex(saved.color)
    const opt = categoryOptions.find(x => x.name === target || (isDefaultCategory(target) && x.isDefault))
    return opt ? opt.color : (isDefaultCategory(target) && !defaultCategoryDeleted ? DEFAULT_COLOR : UNCATEGORIZED_COLOR)
  }

  function fallbackCategoryAfterDelete(deletingName) {
    const remaining = categoryOptions.find(x => x.name !== deletingName && !(isDefaultCategory(deletingName) && x.isDefault))
    if (remaining) return { name: remaining.name, color: remaining.color, label: remaining.name }
    return { name: '', color: UNCATEGORIZED_COLOR, label: uncategorizedLabel() }
  }

  function selectEventCategory(name, explicitColor, allowEmpty) {
    const chosen = String(name || '').trim()
    if (!chosen) {
      if (!allowEmpty && categoryOptions.length > 0) {
        const first = categoryOptions[0]
        $('category').value = first.name
        $('categoryColor').value = first.color
        $('activeCategoryName').textContent = first.name
        $('activeColorDot').style.backgroundColor = first.color
        return
      }
      $('category').value = ''
      $('categoryColor').value = UNCATEGORIZED_COLOR
      $('activeCategoryName').textContent = uncategorizedLabel()
      $('activeColorDot').style.backgroundColor = UNCATEGORIZED_COLOR
      return
    }
    const matched = categoryOptions.find(x => x.name === chosen || (isDefaultCategory(chosen) && x.isDefault))
    if (matched) {
      const color = normalizeHex(explicitColor) || matched.color || DEFAULT_COLOR
      $('category').value = matched.name
      $('categoryColor').value = color
      $('activeCategoryName').textContent = matched.name
      $('activeColorDot').style.backgroundColor = color
      return
    }
    if (categoryOptions.length > 0) {
      const first = categoryOptions[0]
      $('category').value = first.name
      $('categoryColor').value = first.color
      $('activeCategoryName').textContent = first.name
      $('activeColorDot').style.backgroundColor = first.color
    } else {
      $('category').value = ''
      $('categoryColor').value = UNCATEGORIZED_COLOR
      $('activeCategoryName').textContent = uncategorizedLabel()
      $('activeColorDot').style.backgroundColor = UNCATEGORIZED_COLOR
    }
  }

  function countEventsUsingCategory(name) {
    return lastRecords.filter(r => r.kind === 'manual' && (r.category === name || (isDefaultCategory(name) && isDefaultCategory(r.category || '')))).length
  }

  function deleteConfirmText(name, count, fb) {
    if (count > 0) {
      return t(
        `有 ${count} 条事项使用「${name}」，删除后将归入「${fb.label}」。`,
        `${count} event(s) use "${name}" and will move to "${fb.label}".`
      )
    }
    if (!fb.name) {
      return t(
        `确定删除最后一个分类「${name}」？删除后新事项将归入「${fb.label}」。`,
        `Delete the last category "${name}"? New events will default to "${fb.label}".`
      )
    }
    return t(`确定删除分类「${name}」？`, `Delete category "${name}"?`)
  }

  /* ---------- 分类下拉 / 新增 / 全部可删（含默认分类） ---------- */

  function makeTrashIcon() {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('width', '13')
    svg.setAttribute('height', '13')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '1.7')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('stroke-linejoin', 'round')
    svg.setAttribute('aria-hidden', 'true')
    for (const d of ['M2.8 4.4h10.4', 'M6 4.4V3.1c0-.5.4-.9.9-.9h2.2c.5 0 .9.4.9.9v1.3', 'M4.3 4.4l.6 8.3c.1.7.6 1.2 1.3 1.2h3.6c.7 0 1.2-.5 1.3-1.2l.6-8.3', 'M6.8 7.2v4.2', 'M9.2 7.2v4.2']) {
      const p = document.createElementNS(ns, 'path')
      p.setAttribute('d', d)
      svg.append(p)
    }
    return svg
  }

  function renderCategoryMenu() {
    const menu = $('categoryMenu')
    const current = $('category').value.trim()
    menu.replaceChildren()
    if (!categoryOptions.length) {
      const empty = document.createElement('div')
      empty.className = 'cal-combo-empty'
      empty.textContent = tr('暂无分类，点下方新增')
      menu.append(empty)
    }
    for (const item of categoryOptions) {
      const row = document.createElement('div')
      row.className = 'cal-combo-item-row'

      const option = document.createElement('button')
      option.type = 'button'
      option.className = 'cal-combo-option'
      option.dataset.categoryName = item.name
      option.dataset.categoryColor = item.color
      option.setAttribute('role', 'option')
      option.setAttribute('aria-selected', current === item.name ? 'true' : 'false')

      const dot = document.createElement('span')
      dot.className = 'cal-combo-dot'
      dot.style.backgroundColor = item.color
      option.append(dot)

      const text = document.createElement('span')
      text.className = 'cal-combo-text'
      text.textContent = item.name
      option.append(text)

      option.addEventListener('click', e => {
        e.preventDefault()
        selectEventCategory(item.name, item.color)
        closeCategoryMenu()
        syncDiscardBtn()
      })
      row.append(option)

      const del = document.createElement('button')
      del.type = 'button'
      del.className = 'cal-cat-del'
      del.dataset.deleteCategory = item.name
      del.title = tr('删除分类')
      del.setAttribute('aria-label', tr('删除分类') + ' ' + item.name)
      del.append(makeTrashIcon())
      del.addEventListener('click', e => {
        e.preventDefault()
        e.stopPropagation()
        promptDeleteCategoryForm(item.name)
      })
      row.append(del)
      menu.append(row)
    }

    const divider = document.createElement('div')
    divider.className = 'cal-combo-divider'
    menu.append(divider)

    const addBtn = document.createElement('button')
    addBtn.type = 'button'
    addBtn.id = 'addCategoryBtn'
    addBtn.className = 'cal-combo-add'
    addBtn.textContent = tr('＋ 新增分类')
    addBtn.addEventListener('click', e => {
      e.preventDefault()
      openNewCategoryBox()
    })
    menu.append(addBtn)
  }

  function openCategoryMenu() {
    closeNewCategoryBox()
    closeDeleteConfirmForm()
    categoryOpen = true
    renderCategoryMenu()
    $('categoryMenu').hidden = false
    $('categoryTrigger').setAttribute('aria-expanded', 'true')
    if (typeof $('categoryMenu').scrollIntoView === 'function') $('categoryMenu').scrollIntoView({ block: 'nearest' })
  }
  function closeCategoryMenu() {
    if (!categoryOpen) return
    $('categoryMenu').hidden = true
    $('categoryTrigger').setAttribute('aria-expanded', 'false')
    categoryOpen = false
  }
  function toggleCategoryMenu() {
    if (categoryOpen) closeCategoryMenu()
    else openCategoryMenu()
  }

  function promptDeleteCategoryForm(name) {
    closeCategoryMenu()
    closeNewCategoryBox()
    pendingDeleteForm = name
    const fb = fallbackCategoryAfterDelete(name)
    $('catDeleteMsg').textContent = deleteConfirmText(name, countEventsUsingCategory(name), fb)
    $('catDeleteConfirm').hidden = false
  }
  function closeDeleteConfirmForm() {
    pendingDeleteForm = null
    $('catDeleteConfirm').hidden = true
  }

  function openNewCategoryBox() {
    closeCategoryMenu()
    closeDeleteConfirmForm()
    $('newCategoryName').value = ''
    setFormNewCatColor(PRESET_COLORS[2])
    msg('newCategoryError', () => '')
    $('newCategoryBox').hidden = false
    $('newCategoryName').focus()
    if (typeof $('newCategoryBox').scrollIntoView === 'function') $('newCategoryBox').scrollIntoView({ block: 'nearest' })
  }
  function closeNewCategoryBox() {
    $('newCategoryBox').hidden = true
    msg('newCategoryError', () => '')
  }

  async function saveCategoryRecord(name, color) {
    const res = await request('calendar.saveCategory', { name, color })
    if (res && Array.isArray(res.categories)) savedCategories = res.categories
    else {
      const idx = savedCategories.findIndex(x => x.name === name)
      if (idx >= 0) savedCategories[idx] = { name, color }
      else savedCategories.push({ name, color })
    }
    if (res && typeof res.defaultDeleted === 'boolean') defaultCategoryDeleted = res.defaultDeleted
    else if (isDefaultCategory(name)) defaultCategoryDeleted = false
    rebuildCategoryOptions()
  }

  async function deleteCategoryRecord(name) {
    const fb = fallbackCategoryAfterDelete(name)
    const res = await request('calendar.deleteCategory', { name, fallbackName: fb.name, fallbackColor: fb.color })
    if (res && Array.isArray(res.categories)) savedCategories = res.categories
    else savedCategories = savedCategories.filter(x => x.name !== name)
    if (res && typeof res.defaultDeleted === 'boolean') defaultCategoryDeleted = res.defaultDeleted
    else if (isDefaultCategory(name)) defaultCategoryDeleted = true
    const latest = await request('calendar.imports')
    revision = latest.revision
    lastRecords = latest.records
    rebuildCategoryOptions()
    const currentCat = $('category').value.trim()
    if (currentCat === name || (isDefaultCategory(name) && isDefaultCategory(currentCat))) {
      selectEventCategory(fb.name, fb.color, !fb.name)
    }
    if (createDraft && (createDraft.category === name || (isDefaultCategory(name) && isDefaultCategory(createDraft.category)))) {
      createDraft.category = fb.name
      createDraft.color = fb.color
    }
    await refresh()
  }

  async function commitNewCategoryForm() {
    const name = $('newCategoryName').value.trim()
    const color = normalizeHex(newCatColor)
    if (!name || name.length > 60 || !color) {
      msg('newCategoryError', () => tr('请输入分类名称并选择有效颜色'))
      return false
    }
    await saveCategoryRecord(name, color)
    selectEventCategory(name, color)
    closeNewCategoryBox()
    msg('newError', () => '')
    syncDiscardBtn()
    return true
  }

  async function saveNewCategory() {
    const btn = $('saveNewCategory')
    if (btn.disabled) return
    btn.disabled = true
    try { await commitNewCategoryForm() }
    catch (err) { msg('newCategoryError', () => CalLang.error(err)) }
    finally { btn.disabled = false }
  }

  /* ---------- 草稿采集、恢复与丢弃 ---------- */

  function captureFormDraft() {
    return {
      title: $('newTitle').value,
      subtitle: $('subtitle').value,
      notes: $('eventNotes').value,
      category: $('category').value,
      color: $('categoryColor').value,
      startDay: $('newDate').value,
      endDay: $('newEndDate').value,
      multiDay: $('newMultiDay').checked,
      allDay: $('newAllDay').checked,
      startTm: $('newStart').value || '09:00',
      endTm: $('newEnd').value || '10:00'
    }
  }

  function hasMeaningfulDraft(d) {
    if (!d) return false
    const todayDefault = beijingTodayIso()
    const defaultActive = categoryOptions.length ? categoryOptions[0].name : ''
    return !!(
      (d.title && d.title.trim()) ||
      (d.subtitle && d.subtitle.trim()) ||
      (d.notes && d.notes.trim()) ||
      d.multiDay ||
      !d.allDay ||
      (d.category && d.category !== defaultActive) ||
      (d.startDay && d.startDay !== todayDefault)
    )
  }

  function syncFootActions() {
    const foot = $('editorFootActions')
    if (!foot) return
    foot.hidden = $('discardDraftBtn').hidden && $('deleteEvent').hidden
  }

  function syncDiscardBtn() {
    const btn = $('discardDraftBtn')
    if (!btn) return
    if (editing) {
      btn.hidden = true
    } else {
      btn.hidden = !hasMeaningfulDraft(captureFormDraft())
    }
    syncFootActions()
  }

  function applyFormFields(fields) {
    $('newDate').value = fields.startDay
    $('newEndDate').value = fields.endDay
    $('newMultiDay').checked = !!fields.multiDay
    syncMultiDay()
    $('newStart').value = fields.startTm || '09:00'
    $('newEnd').value = fields.endTm || '10:00'
    $('newTitle').value = fields.title || ''
    $('subtitle').value = fields.subtitle || ''
    $('eventNotes').value = fields.notes || ''
    const allowEmpty = fields.category === ''
    selectEventCategory(fields.category !== undefined ? fields.category : (categoryOptions[0]?.name || ''), fields.color || '', allowEmpty)
    $('newAllDay').checked = fields.allDay !== false
    syncAllDay()
    syncDiscardBtn()
  }

  function leaveEditorKeepingDraft() {
    if (currentMode === 'edit') {
      const snap = captureFormDraft()
      if (editing) editDrafts.set(editing, snap)
      else if (hasMeaningfulDraft(snap)) createDraft = snap
      else createDraft = null
    }
    mode('')
  }

  function discardCurrentDraft() {
    if (editing) {
      editDrafts.delete(editing)
      void openEditor(editing)
      return
    }
    createDraft = null
    const current = beijingTodayIso()
    const first = categoryOptions[0]
    applyFormFields({
      title: '', subtitle: '', notes: '',
      category: first ? first.name : '', color: first ? first.color : UNCATEGORIZED_COLOR,
      startDay: current, endDay: current, multiDay: false,
      allDay: true, startTm: '09:00', endTm: '10:00'
    })
    msg('newError', () => '')
    $('newTitle').focus()
  }

  /* ---------- 日期/时间段与模式切换 ---------- */

  function syncMultiDay() {
    const multi = $('newMultiDay').checked
    $('endDateWrap').hidden = !multi
    $('newEndDate').disabled = !multi
    $('datePairRow').classList.toggle('is-multi', multi)
    $('startDateLabel').textContent = tr(multi ? '开始日期' : '日期')
    if (!multi && isIsoDate($('newDate').value)) {
      $('newEndDate').value = $('newDate').value
    }
  }

  function syncAllDay() {
    const day = $('newAllDay').checked
    $('newTimes').hidden = day
    $('newStart').disabled = day
    $('newEnd').disabled = day
    $('modeAllDay').classList.toggle('is-active', day)
    $('modeAllDay').setAttribute('aria-pressed', day ? 'true' : 'false')
    $('modeTimed').classList.toggle('is-active', !day)
    $('modeTimed').setAttribute('aria-pressed', !day ? 'true' : 'false')
  }

  const mode = k => {
    currentMode = k
    document.querySelector('.cal-app').dataset.mode = k
    $('manualForm').hidden = k !== 'edit'
    if (k !== 'edit') {
      closeCategoryMenu()
      closeNewCategoryBox()
      closeDeleteConfirmForm()
    }
    if (k && typeof closeJump === 'function') closeJump()
    if (k && typeof closeCtx === 'function') closeCtx()
    if (k && typeof closeMore === 'function') closeMore()
    if (!k) editing = null
    layout()
  }

  async function loadSavedCategories() {
    try {
      const res = await request('calendar.categories')
      if (res && Array.isArray(res.categories)) savedCategories = res.categories
      if (res && typeof res.defaultDeleted === 'boolean') defaultCategoryDeleted = res.defaultDeleted
    } catch (_) {}
  }

  async function openEditor(uid, presetDate) {
    try {
      const [saved] = await Promise.all([request('calendar.imports'), loadSavedCategories()])
      const r = uid && saved.records.find(x => x.kind === 'manual' && x.uid === uid)
      if (uid && !r) throw Error()
      editing = uid
      revision = saved.revision
      lastRecords = saved.records
      $('manualForm').reset()
      closeCategoryMenu()
      closeNewCategoryBox()
      closeDeleteConfirmForm()
      $('formHeading').textContent = tr(uid ? '编辑事件' : '新增事件')
      rebuildCategoryOptions()

      if (r) {
        const draft = editDrafts.get(uid)
        if (draft) {
          applyFormFields(draft)
        } else {
          let day = true, startDay = null, endDay = null, startTm = '09:00', endTm = '10:00'
          if (r.start && r.start.day) {
            const s = dayStart(r.start.value)
            if (!s) throw Error('请输入有效的开始和结束日期')
            const days = Math.max(1, Math.round(Number(r.elapsed || 86400000) / 86400000))
            startDay = s.toISODate()
            endDay = s.plus({ days: days - 1 }).toISODate()
            day = true
          } else {
            const s = recordStart(r)
            if (!s || !s.isValid) throw Error('请输入有效的开始和结束日期')
            const end = s.plus({ milliseconds: Number(r.elapsed || 0) })
            startDay = s.toISODate()
            endDay = end.toISODate()
            startTm = s.toFormat('HH:mm')
            endTm = end.toFormat('HH:mm')
            day = false
          }
          applyFormFields({
            title: r.title || '', subtitle: r.subtitle || '', notes: r.notes || '',
            category: r.category !== undefined ? r.category : (categoryOptions[0]?.name || ''), color: r.color || '',
            startDay, endDay, multiDay: endDay !== startDay, allDay: day, startTm, endTm
          })
        }
      } else {
        const targetDate = isIsoDate(presetDate) ? presetDate : beijingTodayIso()
        if (createDraft) {
          const restored = { ...createDraft }
          // 右键某天点「新增事项」时保留已有草稿文本，并将日期更新为右键选中的那一天
          if (isIsoDate(presetDate)) {
            restored.startDay = presetDate
            restored.endDay = presetDate
            restored.multiDay = false
          }
          applyFormFields(restored)
        } else {
          const first = categoryOptions[0]
          applyFormFields({
            title: '', subtitle: '', notes: '',
            category: first ? first.name : '', color: first ? first.color : UNCATEGORIZED_COLOR,
            startDay: targetDate, endDay: targetDate, multiDay: false,
            allDay: true, startTm: '09:00', endTm: '10:00'
          })
        }
      }

      $('deleteEvent').hidden = !r
      $('deleteEvent').dataset.armed = ''
      $('deleteEvent').textContent = tr('删除事件')
      syncFootActions()
      msg('newError', () => '')
      mode('edit')
      $('newTitle').focus()
    } catch (err) {
      msg('importStatus', () => CalLang.error(err))
    }
  }

  async function status() {
    const s = await request('google.status')
    $('syncBadge').hidden = !s.enabled
    if (s.enabled) {
      $('syncBadge').textContent = s.error ? t('Google 同步未完成', 'Google sync incomplete') :
        s.conflicts.length ? t('Google 同步冲突：', 'Google conflicts: ') + s.conflicts.length :
        s.pending ? t('Google 待同步：', 'Google pending: ') + s.pending :
        s.last ? t('Google 上次同步 ', 'Google last synced ') + new Date(s.last).toLocaleTimeString() : t('等待首次同步', 'Waiting for first sync')
    }
    return s
  }

  async function tick(force = false) {
    if (busy) return
    busy = true
    try {
      const s = await status()
      if (s.enabled) {
        const v = await request('google.tick', { force })
        if (v.changed) await refresh()
        await status()
      }
    } catch (_) {}
    finally { busy = false }
  }

  async function save(e) {
    e.preventDefault()
    if ($('saveManual').disabled) return
    try {
      if (!$('newCategoryBox').hidden && $('newCategoryName').value.trim()) {
        const ok = await commitNewCategoryForm()
        if (!ok) return
      }

      const title = $('newTitle').value.trim()
      const a = $('newDate').value
      const b = $('newMultiDay').checked ? $('newEndDate').value : a
      const day = $('newAllDay').checked
      if (!title) throw Error('请填写标题和日期')
      if (!isIsoDate(a) || !isIsoDate(b)) throw Error('请输入有效的开始和结束日期')
      if (b < a) throw Error('结束日期不能早于开始日期')
      let start, elapsed
      if (day) {
        const s = dayStart(a), end = dayStart(b), days = Math.round(end.diff(s, 'days').days) + 1
        if (!Number.isFinite(days) || days < 1) throw Error('结束日期不能早于开始日期')
        start = { day: true, value: a, zone: null }
        elapsed = days * 86400000
      } else {
        const st = $('newStart').value.slice(0, 5), et = $('newEnd').value.slice(0, 5)
        if (!TIME_RE.test(st) || !TIME_RE.test(et)) throw Error('请填写有效起止时间，结束需晚于开始')
        const s = DT.fromISO(a + 'T' + st, { zone: BEIJING }), end = DT.fromISO(b + 'T' + et, { zone: BEIJING })
        if (!s.isValid || !end.isValid || end <= s) throw Error('请填写有效起止时间，结束需晚于开始')
        start = { day: false, value: s.toUTC().toISO({ suppressMilliseconds: true }), zone: 'UTC' }
        elapsed = end.toMillis() - s.toMillis()
      }
      $('saveManual').disabled = true
      const category = $('category').value.trim()
      const color = normalizeHex($('categoryColor').value) || findCategoryColor(category) || UNCATEGORIZED_COLOR
      const record = {
        kind: 'manual',
        uid: editing || crypto.randomUUID(),
        title,
        source: '手动',
        start,
        elapsed,
        subtitle: $('subtitle').value.trim(),
        notes: $('eventNotes').value.trim(),
        category,
        color,
        plus: [],
        minus: [],
        rule: null,
        until: null
      }
      const savedUid = editing
      await request('calendar.edit', { revision, action: savedUid ? 'update' : 'create', record })
      if (savedUid) editDrafts.delete(savedUid)
      else createDraft = null
      mode('')
      await refresh()
      go(a)
      msg('importStatus', () => tr('事件已保存'))
      void tick()
    } catch (err) {
      msg('newError', () => CalLang.error(err))
    } finally {
      $('saveManual').disabled = false
    }
  }

  function onLanguageChange() {
    buildSwatchPicker()
    rebuildCategoryOptions()
    const cur = $('category').value.trim()
    if (!cur) selectEventCategory('', UNCATEGORIZED_COLOR, true)
    else if (isDefaultCategory(cur) && !defaultCategoryDeleted) selectEventCategory(defaultCategoryName(), DEFAULT_COLOR)
    if (categoryOpen) renderCategoryMenu()
    if (currentMode === 'edit') syncMultiDay()
  }

  function bind() {
    buildSwatchPicker()

    $('newBtn').onclick = () => void openEditor(null)
    $('manualForm').onsubmit = save

    $('newMultiDay').onchange = () => { syncMultiDay(); syncDiscardBtn() }
    $('newAllDay').onchange = () => { syncAllDay(); syncDiscardBtn() }
    $('modeAllDay').onclick = () => { $('newAllDay').checked = true; syncAllDay(); syncDiscardBtn() }
    $('modeTimed').onclick = () => { $('newAllDay').checked = false; syncAllDay(); syncDiscardBtn(); $('newStart').focus() }

    $('newDate').onchange = e => {
      if (!isIsoDate(e.target.value)) return
      if (!$('newMultiDay').checked) {
        $('newEndDate').value = e.target.value
      } else {
        const end = $('newEndDate').value
        if (!isIsoDate(end) || end < e.target.value) $('newEndDate').value = e.target.value
      }
      syncDiscardBtn()
    }
    for (const id of ['newTitle', 'subtitle', 'eventNotes', 'newEndDate', 'newStart', 'newEnd']) {
      $(id).addEventListener('input', syncDiscardBtn)
    }

    $('backManual').onclick = leaveEditorKeepingDraft
    $('discardDraftBtn').onclick = discardCurrentDraft

    $('categoryTrigger').onclick = toggleCategoryMenu
    document.addEventListener('mousedown', e => {
      if (categoryOpen) {
        if (!$('categoryCombo').contains(e.target) && !$('categoryTrigger').contains(e.target)) closeCategoryMenu()
      }
    })

    $('newCategoryName').addEventListener('input', () => msg('newCategoryError', () => ''))
    $('newCategoryName').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); void saveNewCategory() }
      else if (e.key === 'Escape') { e.preventDefault(); closeNewCategoryBox() }
    })
    $('saveNewCategory').onclick = () => void saveNewCategory()
    $('closeNewCategory').onclick = closeNewCategoryBox

    $('confirmDeleteCat').onclick = async () => {
      if (!pendingDeleteForm) return
      const target = pendingDeleteForm
      closeDeleteConfirmForm()
      try { await deleteCategoryRecord(target) }
      catch (err) { msg('newError', () => CalLang.error(err)) }
    }
    $('cancelDeleteCat').onclick = closeDeleteConfirmForm

    $('deleteEvent').onclick = async () => {
      if (!editing) return
      if ($('deleteEvent').dataset.armed !== editing) {
        $('deleteEvent').dataset.armed = editing
        $('deleteEvent').textContent = t('确认删除？', 'Confirm deletion?')
        return
      }
      try {
        const uid = editing
        await request('calendar.edit', { revision, action: 'delete', uid })
        editDrafts.delete(uid)
        mode('')
        await refresh()
        void tick()
      } catch (e) {
        msg('newError', () => CalLang.error(e))
      }
    }

    const timer = setInterval(() => { if (!document.hidden) void tick() }, 60000)
    window.addEventListener('pagehide', () => clearInterval(timer), { once: true })
    void tick()
  }

  return {
    bind,
    openEditor,
    onLanguageChange,
    closeMode: () => leaveEditorKeepingDraft()
  }
}
