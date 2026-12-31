# 内置词库包目录

> **2026-12-31 更新**：词库主数据已迁移到云端 Supabase `dict_words` 表（三套全量词库），本目录的 `manifest.json` 与 `english2.json` / `cet4.json` 仅作为云端不可用时的离线兜底种子保留（`cet6` 无本地副本）。加载逻辑见 `src/utils/dictLoader.ts`。

所有内置词库包统一放在 `public/dict/` 下，由 `manifest.json` 索引，构建后随静态资源发布到 `/dict/`。

## manifest.json（索引）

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
      "description": "词库简介",
      "defaultInitUnitIndex": 0
    }
  ]
}
```

| 字段 | 说明 |
| --- | --- |
| `id` | 词库唯一标识（小写字母/数字/短横线），存入 `localStorage.vocabflow_preferred_dict` |
| `name` | 词库展示名称（分段选择器、引导弹窗使用） |
| `tag` | 短标签（如「自考」「CET-4」） |
| `file` | 相对 `public/dict/` 的 JSON 文件名 |
| `description` | 一句话简介 |
| `defaultInitUnitIndex` | 首次初始化写入的默认单元下标（从 0 开始，越界时自动取最后一个单元） |

## 词库 JSON（统一 Schema）

```json
{
  "bookTitle": "词库名称（同时作为导入时新建词本的名称）",
  "units": [
    {
      "id": "单元唯一 id",
      "name": "Unit 1 · 单元名",
      "words": [
        {
          "word": "abandon",
          "phonetic": "/əˈbændən/",
          "meaning": "v. 放弃；抛弃",
          "example": "He had to abandon the plan.",
          "example_trans": "他不得不放弃这个计划。"
        }
      ]
    }
  ]
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `bookTitle` | 是 | 非空字符串，首次初始化/广场导入时作为默认词本名 |
| `units` | 是 | 数组；每项含 `id`、`name`、`words[]` |
| `units[].id` | 是 | 单元唯一标识 |
| `units[].name` | 是 | 单元展示名 |
| `units[].words[].word` | 是 | 英文单词，导入时按小写去重 |
| `units[].words[].meaning` | 是 | 中文释义（可为空字符串） |
| `units[].words[].phonetic` | 否 | 音标，缺省为 `""` |
| `units[].words[].example` | 否 | 英文例句，缺省为 `""` |
| `units[].words[].example_trans` | 否 | 例句翻译，缺省为 `""` |

## 校验与容错

校验逻辑见 `src/utils/dictLoader.ts`：

- `manifest.json` 中格式错误的条目会被跳过并在控制台告警，其余词库仍可使用；全部无效时给出可读错误。
- 单个词库 JSON 下载失败、JSON 损坏或缺少必填字段时，仅该词库报错（提示具体到 `units[i].words[j]`），不影响其他词库包和粘贴导入。
- 追加新词库（如六级 `cet6`）：在 `public/dict/` 新增 `cet6.json`（按上述 Schema），并在 `manifest.json` 的 `dicts` 中追加一条即可，无需改动前端代码。
- `cet4.json` 当前为种子单元（2 个单元），后续按同一 Schema 向 `units` 追加完整词表即可。
