;(function(g) {
  'use strict'
  const dict = {
    '返回':'Back','返回（保留草稿）':'Back (keeps draft)','开始时间':'Start time','结束时间':'End time','分类选项':'Category options',
    '预设颜色':'Preset colors','自定义颜色':'Custom color',
    '暂无选项':'No options','请输入有效的开始和结束日期':'Enter valid start and end dates.',
    '＋ 新增分类':'+ New category','新增分类':'New','分类名称':'Category name','输入分类名':'Category name','输入名称':'Name',
    '保存分类':'Save','请输入分类名称并选择有效颜色':'Enter a category name and valid color.','分类已保存':'Category saved',
    '未分类':'Uncategorized','暂无分类，点下方新增':'No categories yet',
    '删除分类':'Delete category','确认删除':'Delete','清空草稿':'Clear draft','当天全部事件':'All events on this day',
    '事件名称':'Event title','日历简称（选填）':'Grid label (opt.)','备注说明（选填）':'Notes (optional)',
    '点击输入年/月/日跳转':'Click to enter Year / Month / Day','年份':'Year','月份':'Month','年':'YYYY','月':'MM','日':'DD',
    '跳转':'Go','请输入有效日期':'Enter a valid date.','日期快捷菜单':'Day actions','＋ 新增事项':'+ New event',
    '补充说明':'Notes','跨天':'Multi-day','勾选后可设置结束日期':'Check to set an end date',
    '时间段':'Time range','时间类型':'Time mode','重试':'Retry',
    '编辑事件':'Edit event','小标题':'Subtitle','开始日期':'Start date','分类':'Category','删除事件':'Delete event',
    '结束日期不能早于开始日期':'End date must not precede start date.',
    '日历':'Orca Calendar','上一月':'Previous month','下一月':'Next month','今天':'Today','回到今天':'Back to today',
    '近期事项':'Recent events','新增事件':'New event','＋ 新增':'+ Add','标题':'Title','日期':'Date','全天':'All day',
    '结束日期':'End date','保存':'Save','取消':'Cancel','关闭':'Close','读取失败':'Could not load events',
    '这段时间无事项':'No events in this period','事件已保存':'Event saved','手动':'Manual','无标题':'Untitled',
    '未能读取导入记录，本地原事项仍可查看。':'Saved entries could not be loaded. Original local events are still available.',
    '未连接插件存储':'Plugin storage is not connected.','导入数据格式异常':'Invalid import storage format.',
    '请填写标题和日期':'Enter a title and date.','请填写有效起止时间，结束需晚于开始':'Enter valid times. The end must be after the start.',
    '无效分类名称':'Invalid category name.','操作失败，请检查输入或存储权限':'Operation failed. Check the input or storage permission.'
  }
  let lang = 'zh-CN', bindings = [], lastMessages = new Map()
  const t = (zh,en) => lang === 'en' ? en : zh
  const tr = zh => t(zh,dict[zh] || zh)
  function error(raw) {
    const s = typeof raw === 'string' ? raw : raw && raw.message || ''
    if (dict[s]) return tr(s)
    if (s.startsWith('无效日期或未识别的时区：')) return t('无效日期或未识别的时区：','Invalid date or unknown time zone: ') + s.split('：').slice(1).join('：')
    return tr('操作失败，请检查输入或存储权限')
  }
  function capture() {
    const walk = document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
    while(walk.nextNode()) {
      const node=walk.currentNode, original=node.nodeValue, key=original.trim()
      if (dict[key]) bindings.push(()=>{node.nodeValue=original.replace(key,tr(key))})
    }
    document.querySelectorAll('[title],[aria-label],[placeholder]').forEach(el=>{
      for (const a of ['title','aria-label','placeholder']) {
        const key=el.getAttribute(a)
        if (dict[key]) bindings.push(()=>el.setAttribute(a,tr(key)))
      }
    })
  }
  function msg(id,fn) { lastMessages.set(id,fn); const el = document.getElementById(id); if (el) el.textContent=fn() }
  function resolve() {
    const host = g.orca && g.orca.locale
    return /^en(?:-|$)/i.test(host || navigator.language) ? 'en' : 'zh-CN'
  }
  function apply(next) {
    lang=next; document.title=tr('日历'); document.documentElement.lang=next
    bindings.forEach(fn=>fn())
    lastMessages.forEach((fn,id)=>{ const el = document.getElementById(id); if (el) el.textContent=fn() })
  }
  g.CalLang={t,tr,error,capture,apply,resolve,msg,get current(){return lang}}
})(globalThis)
