# VocabFlow · 个人极简英语背诵

单页 Web 应用（SPA）：极速录入词库、多模式沉浸背诵、SM-2 简化版抗遗忘复习。界面护眼米白 / 暗黑双主题，桌面端全键盘操作，移动端自适应。

## 技术栈

- Vue 3 (`<script setup>`) + TypeScript + Vite
- Tailwind CSS v4（`@theme` 语义色板，`.dark` 下整体切换）
- Pinia + localforage（IndexedDB 本地缓存；设置存 localStorage）
- Supabase（`@supabase/supabase-js`）云数据库：免登录「空间码」多端同步，未配置时自动降级为纯本地模式
- lucide-vue-next 图标
- 浏览器原生 `speechSynthesis` TTS（美式 `en-US` / 英式 `en-GB`）
- Free Dictionary API 自动补全音标与英文例句（结果本地缓存）

## 快速开始

```bash
pnpm install
cp .env.example .env   # 可选：填入 Supabase 配置以启用云同步
pnpm dev               # 开发：http://localhost:5173
pnpm build             # 类型检查 + 生产构建到 dist/
pnpm preview           # 本地预览生产构建
```

## 云同步（Supabase）

### 1. 配置环境变量

复制 `.env.example` 为 `.env`（已被 `.gitignore` 忽略）并填写：

```dotenv
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
```

未配置或格式错误时不会白屏：顶部显示黄色「本地模式」提示，全部功能仍可用，数据只保存在本机。

### 2. 数据表

应用读写以下两张表（时间列同时兼容 `timestamptz` 与毫秒 `bigint`，写回格式跟随读到的类型，默认 ISO 字符串）：

```sql
create table if not exists word_books (
  id text primary key,
  space_id text not null,
  name text not null,
  created_at timestamptz not null default now()
);
create index if not exists word_books_space_idx on word_books (space_id);

create table if not exists words (
  id text primary key,
  space_id text not null,
  book_id text not null,
  word text not null,
  phonetic text,
  meaning text not null default '',
  example text,
  example_trans text,
  status text not null default 'new',
  repetition integer not null default 0,
  interval integer not null default 0,
  next_review_at timestamptz not null default now(),
  wrong_count integer not null default 0,
  updated_at timestamptz not null default now()
);
create index if not exists words_space_book_idx on words (space_id, book_id);
```

然后执行 [`supabase/rls.sql`](supabase/rls.sql) 启用行级安全：

- `word_books` / `words`：匿名角色只能读写 `space_id` 等于请求头 `x-space-id` 的行，前端每个请求都会带上当前空间码对应的该请求头；
- `dict_words`：公共词库仅允许匿名 `SELECT`，禁止写入 / 修改 / 删除。

> 仅靠 Publishable Key 无法再访问其他空间或改动公共词库；空间码本身仍是访问凭证，请勿公开分享带 `?space=` 的链接。

### 3. 空间码与同步行为

- **空间码**：优先读地址栏 `?space=`，其次 `localStorage` 的 `vocabflow_space_id`，都没有则生成 16 位随机码；通过 `?space=` 链接进入后会把该参数从地址栏清理掉（`history.replaceState`），避免截图泄露或刷新时重复切换。
- **我的空间与最近空间**：首次生成的空间自动标记为「我的空间」（可在弹窗中手动改设）；本机 `localStorage` 记录最近用过的空间码（码 + 最后使用时间 + 可选备注名，最多 10 个，仅存本机、不上云）。同步空间弹窗中列出「最近的空间」，点一下即可切换、当前空间高亮，可单个移除本机记录（不删除云端数据）；当前不在我的空间时弹窗顶部常驻「切回我的空间」。
- **切换与重置**：切换前弹出确认，写明目标空间码后四位，并说明当前空间码会保留在最近列表；待同步队列非空时提示可先同步再继续，直接继续也不会丢 pending（更改保留在原空间的本地队列中，切回或联网后继续上传）。「重置新码」会先通过 repo（带新空间的 `x-space-id` 请求头）把当前空间的词本和单词复制到新空间码下再切换，旧空间数据仍保留。
- **空间码备份提醒**：首次进入某个空间或生成新码时弹窗提示复制保存空间码，弹窗内同时提供「复制空间码」与「复制链接」。
- **顶部云朵按钮 →「同步空间」弹窗**：复制空间码 / 带 `?space=` 的分享链接、最近空间列表、输入空间码切换、重置新码并迁移数据、JSON 导出 / 导入备份。
- **读写策略**：云同步开启时以云端为准，每次读写都会刷新本机 IndexedDB 缓存；云端不可用时自动回退到缓存（顶部红色提示条），离线期间的增删改进入本地队列，恢复网络或点「重试」后按顺序重放。拉取云端前会先重放队列，队列未清空时不覆盖本地缓存；队列的读改写全部串行化，避免并发写互相覆盖。因数据本身非法（约束冲突、字段不存在、无权限等）而无法同步的操作会移入死信跳过，不阻塞后续同步，可在「同步空间」中手动重试。
- **批量导入**：每次 upsert 最多 500 条，超出自动分批。
- **背诵打分**：先同步更新本地状态与界面（零延迟），再异步 upsert 该词到云端。
- **首次连云**：云端与本地数据按 id 并集合并——本地独有的词本 / 单词会补传到云端，本地已有条目以云端为准，之后始终以云端为准。
- **JSON 备份**：导出当前空间全部词本、单词与学习记录（统一读取云端全量，离线时回退缓存）；导入按 id 合并到当前空间，不删除已有数据、不改已有词本名，已存在的单词跳过以保留学习进度。

### 4. 部署（SPA 回退）

- Vercel：根目录 `vercel.json` 已配置 `rewrites` 到 `/index.html`，在项目环境变量中配置 `VITE_SUPABASE_URL`、`VITE_SUPABASE_ANON_KEY` 即可。
- Netlify / Cloudflare Pages 等：`public/_redirects`（构建后位于 `dist/_redirects`）已配置 `/* /index.html 200`。
- 部署后把带 `?space=你的空间码` 的链接发给其他设备即可免登录同步。

## 内置词库（云端全量词库）

词库主数据存于 Supabase `dict_words` 表，前端经 PostgREST 分页（Range，每页 1000 行）拉取；`public/dict/*.json` 仅作离线兜底种子。加载逻辑见 `src/utils/dictLoader.ts`。

- **三套全量词库**：`english2` 自考英语（二）词汇（4242 词）、`cet4` 英语四级词汇（4544 词）、`cet6` 英语六级词汇（3991 词），按单元分组，单元按 Unit 数字顺序排列。
- **首次初始化**：当前空间没有任何词本（云端 `word_books` 为空，本地模式则为本地为空）时弹出「选择初始词库」，默认选中 `english2`（若 `localStorage.vocabflow_preferred_dict` 有偏好则优先），只拉取单元列表与 Unit 1 的单词；确认后只写入 Unit 1，不会一次性拉取整套词库。跳过/完成状态按空间码记录在 `localStorage.vocabflow_onboarded:<spaceId>`，重置新空间码后会重新引导。
- **内置词库广场**：首页「内置词库」按钮，或词本内「批量导入 → 内置词库」标签页。整套词库按需分页拉取并缓存，列出各单元词数与「已导入 / 部分导入 / 未导入」状态（按当前 `space_id` 全部词本中的单词计算）；支持单单元导入与全部导入，写入时按单词（忽略大小写）去重，超过 500 条自动分批 upsert 到云端。导入目标优先当前词本，否则使用同名（`dict_title`）词本，不存在则自动新建。
- **容错**：云端不可用或超时时自动回退到 `public/dict/` 本地种子词库并提示（`cet6` 无本地副本，给出可读错误）；本地也失败时展示错误条与「重试」，不影响其他词库与粘贴导入。

## 功能

- **词本管理**：新建 / 重命名 / 删除词本，展示掌握进度与待复习数量。
- **极速录入**：
  - 单个添加，输入单词失焦或点「自动补全」即可联网填充音标、例句；
  - 批量导入：每行 `单词 | 中文释义 | 英文例句（可选）`，分隔符支持 `|`、`｜`、Tab，`#` 开头为注释；重复词自动跳过；可边导入边补全（4 并发，单次请求 10s 超时），也可随时跳过；
  - 内置词库：按单元一键导入自考英语（二）/ 四级 / 六级全量词库，自动去重并分批写入云端（详见上文「内置词库」）。
- **四种背诵模式**：
  - 认词：看单词回想释义，自评「忘记 / 模糊 / 认识」；
  - 选择：四选一辨析词义；
  - 拼写：看释义拼写单词，自动判分；
  - 听音：听发音回想单词与释义，可重听。
- **学习范围**：智能复习（到期复习 + 每日新词上限）/ 仅复习到期 / 仅学新词 / 全部过一遍。
- **SM-2 简化版**：
  - 忘记：连续次数清零，10 分钟后到期，本轮内 3 张卡片后重现，错误计数 +1；
  - 模糊：间隔 ×1.2（首次 1 天）；
  - 认识：间隔 1 → 3 → ×2.5 天递增，间隔 ≥ 15 天标记为「已掌握」。
- **设置**：发音口音、自动发音开关、每日新词上限（5–200）、浅色 / 暗黑主题切换。

## 键盘快捷键（学习页）

| 按键 | 作用 |
| --- | --- |
| `空格` | 显示答案 / 继续下一题 |
| `1` `2` `3` | 忘记 / 模糊 / 认识（认词、听音模式显示答案后） |
| `1`–`4` | 选择模式选择选项 |
| `S` | 朗读当前单词（听音模式为重听） |
| `Esc` | 退出学习 |

## 词典 API 与代理说明

- 开发环境通过 Vite 服务端代理 `/dict-api/*` 转发到 `https://api.dictionaryapi.dev/api/v2/entries/en/*`（见 `vite.config.ts`），可规避浏览器 CORS 及本机代理导致的问题。
- 生产构建默认直连 Free Dictionary API；若直连失败会回退请求同源 `/dict-api/*`，部署时可在静态服务器 / 反向代理上配置同名转发（可选）。补全失败不影响导入与学习，可在词条编辑中手动填写。
