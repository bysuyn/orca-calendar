# 日历 · Orca Calendar

圆润可爱风格的 [Orca](https://github.com/stablyai/orca-plugins) 本地优先农历月历与日程管理面板插件。

> **English Summary:** **Orca Calendar** is a local-first lunar calendar and schedule sidebar plugin for Orca featuring a rounded, compact UI (`280px` / `340px` / `600px+`), light & dark themes, automatic zh-CN / English localization, cross-week continuous multi-day banners, custom color-coded categories, right-click quick event creation, draft preservation, and optional user-owned Google Calendar two-way sync.

---

## 核心特性

- **圆润自适应月历网格**
  - 支持公历、农历、二十四节气与常见中英文节日显示，窄栏（`280px` / `340px`）与宽栏（`600px+`）自适应排版。
  - **按天自适应排版**：当天无事件的格子垂直居中放大日期与农历/节日；当天有事件的格子保持紧凑单排顶部，周行高度严格遵循「有事件周 ≥ 空周基准」且垂直间距均匀一致。
  - **跨周连续多天条幅**：多天事件在月历中渲染为连续跨天条幅，跨周自然续接、零重叠、不裁字。
  - **最多 3 排/天封顶 + 不增高 `+N` 角标**：单日超过 3 项事件时，在日期行右侧以紧凑 `+N` 胶囊标注（不额外拉高周行），点击弹出当天全部事件浮层。
- **高效交互与紧凑编辑**
  - 顶部阳历与农历同行居中显示，点击即可展开单排紧凑「`年 / 月 / 日` + 跳转」输入条（支持仅填年份、年月或年月日）。
  - 任意日期格子支持**右键快捷菜单**（「＋ 新增事项」及当日手动事件安全编辑入口）。
  - 新增/编辑表单展开在月历下方（顶部月历不折叠）；左上返回键自动保留草稿（可一键清空草稿），右上角「保存」按钮不额外占行；支持单日/跨天、全天/时间段、小标题（月历简称）与多行补充说明。
- **自由分类与色卡**
  - 内置 10 颗糖果预设色卡 + 彩虹自定义取色器；支持新增与删除任意分类（含默认分类「工作」），删除有引用事件的分类前先提示确认并安全迁移至剩余分类或「未分类」。
- **语言与主题**
  - 自动跟随 Orca / 系统语言（中文显示名「日历」，英文显示名 `Orca Calendar`）与浅色/深色主题。
  - 注：受 Orca `manifestVersion: 2` 清单单字段限制，`orca-plugin.json` 中的 `name` 与 `panels[].title` 固定显示「日历」；面板内英文 `document.title`、可访问标签、英文文案与 OAuth 英文提示页统一为 `Orca Calendar`。

---

## 安装

要求 Orca `>= 1.4.246`。已在 macOS 27.0 (arm64) / Orca 1.4.320 通过校验、检查、单元测试与 Google 同步模拟测试（默认本地事件路径 `~/.orca-calendar/events.json`）。

```bash
git clone https://github.com/bysuyn/orca-calendar.git
orca plugin install ./orca-calendar
```

安装时 Orca 会提示批准插件所需权限（`trusted-worker`、`storage:own`、`secrets:own`），按终端提示附带 `--approve <fingerprint>` 确认即可。

---

## 本地数据目录与配置

### 1. 只读本地日程 JSON（可选）

插件除了通过界面手动创建并保存在 Orca 插件私有存储（`storage:own`）中的日程外，还会只读加载一个本地 JSON 文件，方便外部脚本或手工维护固定日程。

默认读取路径与环境变量优先级如下（从高到低）：

1. `ORCA_CALENDAR_EVENTS_PATH`：直接指定事件 JSON 文件路径
2. `ORCA_CALENDAR_DATA_DIR`：指定数据目录（读取 `${ORCA_CALENDAR_DATA_DIR}/events.json`）
3. 默认路径：`~/.orca-calendar/events.json`

若该文件不存在或尚未创建，插件会自动返回空列表，不影响界面手动增删改查。事件 JSON 结构请参考 [`examples/events.example.json`](examples/events.example.json)，环境变量与可选同步字段说明见 [`examples/config.example.json`](examples/config.example.json)。

### 2. 可选 Google Calendar 双向同步

- 插件源码中提供完整的 Google Calendar API v3 双向同步引擎（`src/google.ts`、`src/sync.ts`），**默认完全关闭、不联网、不内置任何 OAuth 凭据**。
- 如需接入，用户需在自己的 Google Cloud 项目中启用 Calendar API、创建 **Desktop OAuth Client**，并通过本机回环回调 + PKCE（`calendar.events.owned`）单独授权给自有日历 ID；令牌仅写入 Orca 加密密钥库（`secrets:own`），不会写入日志或前端面板。

---

## 隐私与安全声明

- **本地优先**：所有手动日程、分类和配置仅保存在本机 Orca 插件私有存储与用户本地目录，无任何遥测、统计上报或第三方服务器通信。
- **只读保护**：插件对本地 `events.json` 严格只读，绝不覆写或篡改用户的原始日程文件。
- **零内置凭据**：本仓库不包含任何个人路径、真实日程、邮箱、令牌或 OAuth Client ID/Secret。

---

## 开发与测试

```bash
# Orca 插件清单与 worker 检查及单元测试
orca plugin validate .
orca plugin check .
orca plugin test .

# Google 同步引擎离线合成测试（Node 24+）
node tests/google-sync.mjs

# 浏览器 UI 回归测试（需本地 Chromium 与 playwright-core）
# 设置 PW_MODULE 与 CHROMIUM_PATH 后运行：
node tests/browser.mjs
```

---

## 第三方依赖许可

本插件前端随包内置以下开源库（无运行时外部 CDN）：

- FullCalendar v5（MIT）
- lunar-javascript（MIT）
- ical.js（MPL-2.0，见 `panel/lib/licenses/ical.js.license`）
- Luxon（MIT，见 `panel/lib/licenses/luxon.license`）
- rrule（BSD-3-Clause，见 `panel/lib/licenses/rrule.license`）
- tslib（0BSD，见 `panel/lib/licenses/tslib.license`）

## License

[MIT](LICENSE) © 2026 Suyn
