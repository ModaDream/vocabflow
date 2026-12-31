# VocabFlow 内置词库包架构说明

> **2026-12-31 更新**：词库已改为云端优先。主数据存于 Supabase `dict_words` 表（`english2` 自考英语（二）词汇 4242 词 / `cet4` 英语四级词汇 4544 词 / `cet6` 英语六级词汇 3991 词，每单元 50 词，Unit 1~N），`src/utils/dictLoader.ts` 通过 PostgREST 分页拉取；本文档描述的 `public/dict/*.json` + `manifest.json` 仅作为云端不可用时的离线兜底种子保留。`cet6` 无本地副本。
>
> 适用版本：多词库包架构（`english2` / `cet4`）
> 相关目录：`public/dict/`、`src/utils/dictLoader.ts`、`src/components/DictPlaza.vue`、`src/components/DictOnboarding.vue`

## 目录

- [1. 背景与目标](#1-背景与目标)
- [2. 目录结构](#2-目录结构)
- [3. 索引文件 manifest.json](#3-索引文件-manifestjson)
- [4. 词库包 JSON Schema](#4-词库包-json-schema)
- [5. 加载与校验](#5-加载与校验)
- [6. 首次初始化引导](#6-首次初始化引导)
- [7. 内置词库广场](#7-内置词库广场)
- [8. 与云同步的衔接](#8-与云同步的衔接)
- [9. 扩展新词库](#9-扩展新词库)
- [10. 变更文件清单](#10-变更文件清单)
- [11. 自测清单](#11-自测清单)
- [12. 常见问题](#12-常见问题)

---

## 1. 背景与目标

原实现只有一套「英语（二）」内置词库，并以写死的 18 个演示单词作为空词本兜底。本次升级为**多词库包架构**：

| 目标 | 实现方式 |
| --- | --- |
| 多词库统一管理 | `public/dict/manifest.json` 索引 + 每个词库一个独立 JSON |
| 可扩展（六级 / 自定义） | 新增 JSON 并在 manifest 注册即可，无需改动前端代码 |
| 首次使用不写错库 | 空空间弹出「选择初始词库」引导，仅写入所选词库的默认单元 |
| 按需导入 | 「内置词库」广场展示单元列表与已导入状态，支持单单元 / 全部导入 |
| 不重复写入云端 | 按整个 `space_id` 的单词（忽略大小写）去重，超 500 条自动分批 |
| 容错 | 单个词库包损坏 / 缺字段时给出可读错误，不阻塞其他词库 |

---

## 2. 目录结构

```text
public/
└── dict/
    ├── manifest.json      # 词库索引（唯一入口）
    ├── english2.json      # 英语（二）核心高频词汇：4 个单元，共 48 词
    ├── cet4.json          # 大学英语四级核心词汇：2 个种子单元，共 16 词
    └── README.md          # 词库包字段说明与扩展指南

src/
├── utils/
│   └── dictLoader.ts      # 加载、Schema 校验、偏好与引导标记、工具函数
├── components/
│   ├── DictOnboarding.vue # 首次「选择初始词库」引导弹窗
│   ├── DictPlaza.vue      # 「内置词库」广场面板
│   └── ImportModal.vue    # 「粘贴导入 / 内置词库」双 tab 导入弹窗
└── views/
    ├── HomeView.vue       # 首页「内置词库」入口
    └── BookView.vue       # 词本内导入入口（移除示例词载入）
```

构建后 `public/dict/*` 会原样复制到 `dist/dict/*`，运行时通过 `${BASE_URL}dict/<file>` 访问。

---

## 3. 索引文件 manifest.json

`manifest.json` 维护全部可用词库，顶层结构：

```json
{
  "version": 1,
  "updatedAt": "2026-12-31",
  "dicts": [
    {
      "id": "english2",
      "name": "自考英语（二）词汇",
      "tag": "自考",
      "file": "english2.json",
      "description": "自考英语（二）核心高频词汇，按主题单元分组，适合作为默认词库",
      "defaultInitUnitIndex": 0
    }
  ]
}
```

`dicts[]` 每项字段：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | 是 | 词库唯一标识（统一转小写），写入 `localStorage.vocabflow_preferred_dict` |
| `name` | string | 是 | 展示名称，用于分段选择器、引导弹窗、错误提示 |
| `tag` | string | 否 | 短标签，如「自考」「CET-4」 |
| `file` | string | 是 | 相对 `public/dict/` 的文件名；也支持以 `/` 或 `http(s)://` 开头的绝对地址 |
| `description` | string | 否 | 一句话简介，显示在词库选择器下方 |
| `defaultInitUnitIndex` | number | 否 | 首次初始化写入的单元下标（从 0 开始）；缺省或越界时回退到最后一个单元 |

> 兼容性：`manifest.json` 顶层既支持 `{ "dicts": [...] }`，也直接支持数组 `[...]`。
> 校验时缺少 `id` / `name` / `file`、`id` 重复的条目会被跳过并在控制台告警，不影响其余词库。

---

## 4. 词库包 JSON Schema

每个词库 JSON 遵循统一 Schema：

```json
{
  "bookTitle": "英语（二）核心高频词汇",
  "units": [
    {
      "id": "e2-u1",
      "name": "Unit 1 · 核心动词（一）",
      "words": [
        {
          "word": "abandon",
          "phonetic": "/əˈbændən/",
          "meaning": "v. 放弃；抛弃",
          "example": "He had to abandon the plan because of a lack of funds.",
          "example_trans": "由于资金不足，他不得不放弃这个计划。"
        }
      ]
    }
  ]
}
```

字段说明：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `bookTitle` | string | 是 | 词库名称；首次初始化 / 广场导入时作为新建词本的默认名称 |
| `units` | array | 是 | 单元列表，不能为空 |
| `units[].id` | string | 是 | 单元唯一标识 |
| `units[].name` | string | 是 | 单元展示名 |
| `units[].words` | array | 是 | 单元内单词列表 |
| `units[].words[].word` | string | 是 | 英文单词；导入时按 `trim().toLowerCase()` 去重 |
| `units[].words[].meaning` | string | 是 | 中文释义（必须存在，可为空字符串） |
| `units[].words[].phonetic` | string | 否 | 音标，缺省为 `""` |
| `units[].words[].example` | string | 否 | 英文例句，缺省为 `""` |
| `units[].words[].example_trans` | string | 否 | 例句中文翻译，缺省为 `""`；写入云端时映射为 `example_trans` |

> 允许出现额外字段（如 `cet4.json` 中的 `_comment`），加载时会被忽略。

### 当前内置词库

| id | 名称 | 文件 | 单元数 | 词数 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `english2` | 英语（二） | `english2.json` | 4 | 48 | 核心动词（一/二）、高频名词、高频形容词与副词 |
| `cet4` | 英语四级 | `cet4.json` | 2 | 16 | 种子单元（校园与学习、社会与科技），后续按同一 Schema 追加 |

---

## 5. 加载与校验

加载工具位于 `src/utils/dictLoader.ts`，对外导出：

| 导出 | 作用 |
| --- | --- |
| `loadManifest(force?)` | 加载并校验 `manifest.json`，结果按模块缓存；失败后下次调用自动重试 |
| `loadDictPack(entry, force?)` | 按 manifest 条目加载并校验单个词库包，按 `id` 缓存；失败后自动清除缓存以便重试 |
| `parseManifest(raw)` | 纯函数校验 manifest，返回 `{ dicts, warnings }` |
| `parseDictPack(raw, name)` | 纯函数校验词库包，缺字段时抛出 `DictLoadError` |
| `pickInitUnit(pack, defaultIndex)` | 取默认初始化单元（越界回退最后一个） |
| `toNewWordInputs(words)` | 词库单词 → `NewWordInput`（`example_trans` → `exampleTrans`） |
| `wordKey(word)` | 去重键：`trim().toLowerCase()` |
| `getPreferredDictId()` / `setPreferredDictId(id)` | 读写 `localStorage.vocabflow_preferred_dict` |
| `isSpaceOnboarded(spaceId)` / `markSpaceOnboarded(spaceId)` | 读写 `localStorage.vocabflow_onboarded:<spaceId>` |

### 校验规则与错误提示

| 场景 | 提示示例 | 影响范围 |
| --- | --- | --- |
| manifest 缺少 `dicts` 数组 | `词库索引 manifest.json 格式错误：缺少 dicts 数组` | 广场整体报错，仍可使用粘贴导入 |
| manifest 条目缺字段 / id 重复 | 控制台告警 `manifest.dicts[4] 缺少 id / name / file，已跳过` | 仅跳过该条目 |
| 词库文件 HTTP 错误 | `词库「英语四级」加载失败：HTTP 404` | 仅当前词库 |
| 词库文件网络不可用 | `词库「英语四级」加载失败：网络不可用（Failed to fetch）` | 仅当前词库 |
| 词库文件不是合法 JSON | `词库「损坏测试」不是有效的 JSON，请检查文件格式` | 仅当前词库 |
| 缺少 `bookTitle` | `词库「缺字段测试」格式错误：缺少 bookTitle 字段` | 仅当前词库 |
| 单元缺少 `id` / `name` / `words` | `词库「x」格式错误：units[0] 缺少 name 字段` | 仅当前词库 |
| 单词缺少 `word` / `meaning` | `词库「x」格式错误：units[0].words[1]（beta）缺少 meaning 字段` | 仅当前词库 |

出错时界面展示红色提示条 + 「重试」按钮，提示中明确说明「不影响其他词库与粘贴导入」。

---

## 6. 首次初始化引导

### 触发条件

`App.vue` 在初始化完成或切换空间（`vocab.loadVersion` 变化）后判断，**同时满足**才弹出 `DictOnboarding`：

1. `vocab.ready` 为真且已解析出 `spaceId`；
2. 当前空间的词本列表为空（云端模式为 `word_books` 为空，本地模式为本地缓存为空）；
3. 当前空间未被引导过：`localStorage.vocabflow_onboarded:<spaceId>` 不存在；
4. 云端模式且上次同步无错误（离线时无法确认云端是否为空，暂不打扰）。

### 交互流程

```text
空空间首次打开
  └─ 弹出「选择初始词库」
       ├─ 默认选中 english2（若 vocabflow_preferred_dict 有有效偏好则优先）
       ├─ 可切换 cet4（实时加载并预览默认单元名称、词数、前几个单词）
       ├─ 可选「跳过 / 手动导入」→ 记录 onboarded 标记，不写入任何数据
       └─ 确认导入
            ├─ 写入 vocabflow_preferred_dict = <所选词库 id>
            ├─ 新建词本：名称 = bookTitle
            ├─ addWords 写入 defaultInitUnitIndex 对应单元（仅第一个单元）
            ├─ 写入 vocabflow_onboarded:<spaceId> = 1
            └─ 自动进入该词本
```

- 弹窗右上角关闭、Esc、点击遮罩均视为「跳过」，同样记录该空间的 onboarded 标记，不会反复打扰。
- 在「同步空间」弹窗里**重置新码**后，新空间为空且未引导，会再次弹出引导；切回旧空间码不会重复弹出。
- 选择词库时会同步更新 `vocabflow_preferred_dict`，作为下次引导和广场的默认选中项。

---

## 7. 内置词库广场

### 入口

| 位置 | 组件 | 导入目标 |
| --- | --- | --- |
| 首页「内置词库」按钮（词本列表头部 / 空状态） | `HomeView` → `Modal` + `DictPlaza` | 自动：同名（`bookTitle`）词本，不存在则新建 |
| 词本内「批量导入 → 内置词库」标签页 | `ImportModal` → `DictPlaza :target-book-id="vocab.activeBookId"` | 当前词本 |
| 词本空状态「内置词库」按钮 | `BookView` → `ImportModal(initialTab='dict')` | 当前词本 |

### 已导入状态计算

- 打开面板时先 `vocab.persistWords()` 落盘未写入的改动，再通过 `repo.listAllWords(spaceId)` 拉取当前空间**全部词本**的单词，构建小写单词集合。
- 对选中词库的每个单元计算：`imported = 单元内命中集合的词数`，`missing = total - imported`。
- 状态：`已导入 x/y`（全部命中）、`部分导入 x/y`（部分命中）、`未导入 · y 词`（0 命中）。
- 因为按整个空间计算，即便目标词本是空的新词本，只要单词已存在于空间内其他词本，也会显示「已导入」并禁止重复导入。

### 导入规则

| 规则 | 说明 |
| --- | --- |
| 去重 | 以 `word.trim().toLowerCase()` 为键，跳过空间内已存在以及本批次内重复的单词 |
| 单个单元导入 | 仅提交该单元中缺失的单词 |
| 全部导入 | 合并所有单元中缺失的单词一次提交，按钮文案显示剩余词数；全部导入后按钮禁用并显示「已全部导入」 |
| 目标词本 | 优先当前词本（`targetBookId`）；否则查找名称等于 `bookTitle` 的词本；都不存在则新建 |
| 写入方式 | 复用 `vocab.addWords()`：本地状态与缓存先更新，再通过 `repo.saveWords()` 批量 upsert 到 Supabase，单次最多 500 条自动分批 |
| 反馈 | Toast 提示导入数量与跳过的重复词数量，例如「已导入 24 个单词到「英语（二）核心高频词汇」，跳过 24 个重复词」 |

---

## 8. 与云同步的衔接

词库导入产生的数据与手动录入完全一致，走同一套存储层：

- `word_books`：`{ id, space_id, name, created_at }`
- `words`：`{ id, space_id, book_id, word, phonetic, meaning, example, example_trans, status, repetition, interval, next_review_at, wrong_count, updated_at }`
- 新导入的单词 `status = 'new'`、`repetition = 0`、`interval = 0`、`wrong_count = 0`、`next_review_at = 导入时间`。
- 批量写入由 `repo.ts` 的 `WRITE_BATCH_SIZE = 500` 控制，超出自动拆分为多次 upsert。
- 离线时导入操作进入本地队列（`pending:<spaceId>`），恢复网络或点击「重试」后按顺序重放，不影响本地已导入的显示。

---

## 9. 扩展新词库

以新增六级词库 `cet6` 为例：

1. 在 `public/dict/` 新建 `cet6.json`：

   ```json
   {
     "bookTitle": "大学英语六级核心词汇",
     "units": [
       {
         "id": "cet6-u1",
         "name": "Unit 1 · 高频词",
         "words": [
           {
             "word": "ambiguous",
             "phonetic": "/æmˈbɪɡjuəs/",
             "meaning": "adj. 模棱两可的；含糊不清的",
             "example": "The wording of the contract is ambiguous.",
             "example_trans": "合同的措辞含糊不清。"
           }
         ]
       }
     ]
   }
   ```

2. 在 `public/dict/manifest.json` 的 `dicts` 追加：

   ```json
   {
     "id": "cet6",
     "name": "英语六级",
     "tag": "CET-6",
     "file": "cet6.json",
     "description": "大学英语六级核心词汇",
     "defaultInitUnitIndex": 0
   }
   ```

3. 刷新页面即可在引导弹窗与「内置词库」广场中看到新词库，无需修改前端代码。

> 向已有词库追加词表（如补全 `cet4.json`）：按同一 Schema 向 `units` 数组追加单元即可；已导入过的单词会自动去重，只需导入新增单元。

---

## 10. 变更文件清单

| 文件 | 类型 | 说明 |
| --- | --- | --- |
| `public/dict/manifest.json` | 新增 | 词库索引 |
| `public/dict/english2.json` | 新增 | 英语（二）核心高频词汇（4 单元 48 词） |
| `public/dict/cet4.json` | 新增 | 英语四级种子词库（2 单元 16 词） |
| `public/dict/README.md` | 新增 | 词库包字段说明与扩展指南 |
| `src/utils/dictLoader.ts` | 新增 | 词库加载、校验、偏好与引导标记 |
| `src/components/DictOnboarding.vue` | 新增 | 首次「选择初始词库」引导弹窗 |
| `src/components/DictPlaza.vue` | 新增 | 「内置词库」广场面板 |
| `src/components/ImportModal.vue` | 修改 | 升级为「粘贴导入 / 内置词库」双 tab |
| `src/views/BookView.vue` | 修改 | 移除示例词载入，接入内置词库入口 |
| `src/views/HomeView.vue` | 修改 | 新增「内置词库」入口与弹窗 |
| `src/App.vue` | 修改 | 空空间首次引导判断与渲染 |
| `src/stores/vocab.ts` | 修改 | 新增 `loadVersion` 表示空间数据加载完成 |
| `src/components/SpaceModal.vue` | 修改 | 切换 / 重置空间后关闭空间弹窗 |
| `src/lib/sample.ts` | 删除 | 移除原有演示单词 |
| `README.md` | 修改 | 补充内置词库章节 |

---

## 11. 自测清单

### 首次引导

- [ ] 使用全新空间（或清空 `localStorage` / IndexedDB）打开首页，自动弹出「选择初始词库」，默认选中「英语（二）」
- [ ] 切换到「英语四级」，预览更新为 `大学英语四级核心词汇 / Unit 1 · 校园与学习（8 词）`
- [ ] 切回「英语（二）」点击确认，自动创建词本并进入，词数为 12，单词含音标、释义、例句、例句翻译
- [ ] `localStorage.vocabflow_preferred_dict === 'english2'`，`vocabflow_onboarded:<spaceId> === '1'`
- [ ] 刷新页面不再弹出引导
- [ ] 在「同步空间」重置新码后重新弹出引导；选择「跳过 / 手动导入」后关闭，首页为空且不再重复弹出
- [ ] 重置后通过带旧 `?space=` 的链接访问，直接进入旧空间且不弹引导

### 词库广场

- [ ] 首页「内置词库」打开广场，显示 `已导入 12 / 48`，Unit 1 为「已导入 12/12」，其余单元为「未导入 · 12 词」
- [ ] 点击 Unit 2「导入」，提示「已导入 12 个单词到「英语（二）核心高频词汇」」，汇总变为 `24 / 48`
- [ ] 切换到「英语四级」，「全部导入（16 词）」自动新建词本「大学英语四级核心词汇」并写入 16 词
- [ ] 切回「英语（二）」点击「全部导入（24 词）」，提示跳过 24 个重复词，汇总变为 `48 / 48`，按钮显示「已全部导入」
- [ ] 新建空词本 → 批量导入 → 内置词库，所有单元仍显示已导入（按整个空间去重）
- [ ] 「粘贴导入」标签页功能不受影响

### 云端检查（配置 `.env` 后）

- [ ] 首次引导确认后，Supabase `word_books` 出现 1 条对应词本记录，`words` 出现 12 条记录，`space_id` / `book_id` 正确
- [ ] 广场导入全部词库后，`words` 总数为 64（英语（二）48 + 英语四级 16），无重复 `word`
- [ ] 另一台设备打开 `?space=<空间码>`，直接显示词本与词数，不弹引导；广场显示 `已导入 48 / 48`
- [ ] 网络断开时导入仍写入本地并进入待同步队列，恢复后点「重试」云端补齐

### 容错

- [ ] manifest 中追加缺少 `file` 的条目：控制台告警并跳过，其他词库正常显示
- [ ] 切换到 JSON 损坏的词库：提示「词库「xxx」不是有效的 JSON，请检查文件格式」
- [ ] 切换到缺少 `meaning` 的词库：提示具体位置，如 `units[0].words[1]（beta）缺少 meaning 字段`
- [ ] 出错后切回其他词库仍可正常加载与导入

---

## 12. 常见问题

**Q：为什么导入后新单词没有出现在当前打开的词本里？**
A：从首页打开的广场会优先导入到与 `bookTitle` 同名的词本；若不存在则新建。从词本内打开的广场始终导入当前词本。

**Q：同一个单词在英语（二）和英语四级词库里都有，会重复导入吗？**
A：不会。已导入状态与去重都按当前 `space_id` 下全部词本计算，忽略大小写。

**Q：`example_trans` 和前端字段 `exampleTrans` 的关系？**
A：词库 JSON 与 Supabase `words` 表使用下划线命名 `example_trans`，前端 `WordItem` 使用驼峰 `exampleTrans`，由 `toNewWordInputs()` 与 `repo.ts` 的映射函数负责转换。

**Q：词库文件很大时会不会卡顿？**
A：词库包按需加载并按 `id` 缓存；导入时先更新本地状态再分批（每批 ≤ 500 条）upsert 到云端，单次「全部导入」只提交缺失单词。
