import type { NewWordInput } from '../types'

export interface DictManifestEntry {
  id: string
  name: string
  tag: string
  /** 本地离线兜底文件名（相对 public/dict/）；为空表示无本地副本 */
  file: string
  description: string
  /** 首次初始化写入的默认单元下标 */
  defaultInitUnitIndex: number
}

export interface DictWord {
  word: string
  phonetic: string
  meaning: string
  example: string
  example_trans: string
}

export interface DictUnit {
  id: string
  name: string
  words: DictWord[]
}

export interface DictPack {
  bookTitle: string
  units: DictUnit[]
}

export interface ManifestLoadResult {
  dicts: DictManifestEntry[]
  warnings: string[]
}

export type DictSource = 'cloud' | 'local'

export interface DictUnitSummary {
  id: string
  name: string
  wordCount: number
}

export interface DictOutline {
  bookTitle: string
  units: DictUnitSummary[]
  source: DictSource
  /** 非空表示云端加载失败并已回退到本地种子词库 */
  warning: string
}

export interface DictPackResult {
  pack: DictPack
  source: DictSource
  warning: string
}

export interface DictUnitResult {
  unit: DictUnit
  bookTitle: string
  source: DictSource
  warning: string
}

export class DictLoadError extends Error {
  readonly dictId?: string

  constructor(message: string, dictId?: string) {
    super(message)
    this.name = 'DictLoadError'
    this.dictId = dictId
  }
}

const PREFERRED_KEY = 'vocabflow_preferred_dict'
const ONBOARDED_PREFIX = 'vocabflow_onboarded:'

// 云端词库（Supabase dict_words 表）。publishable key 可安全暴露在前端；优先使用环境变量配置
const CLOUD_URL = (
  (import.meta.env.VITE_SUPABASE_URL ?? '').trim() || 'https://iomrvrpzihxyktcaehsi.supabase.co'
).replace(/\/+$/, '')
const CLOUD_KEY =
  (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim() || 'sb_publishable_5X3ND_EFkrg_BxWMiJgXpg_zQIrj-ks'

/** PostgREST 单次默认最多返回 1000 行，必须用 Range 分页拉全 */
const CLOUD_PAGE_SIZE = 1000
const CLOUD_MAX_PAGES = 200
/** 并发拉取页数上限，避免打爆免费档数据库连接 */
const CLOUD_CONCURRENCY = 5
const CLOUD_TIMEOUT_MS = 20000

/** 三套全量词库；name 与云端 dict_words.dict_title 保持一致 */
const CLOUD_DICTS: DictManifestEntry[] = [
  {
    id: 'english2',
    name: '自考英语（二）词汇',
    tag: '自考',
    file: 'english2.json',
    description: '自考英语（二）全量词汇，按单元分组，适合作为默认词库',
    defaultInitUnitIndex: 0,
  },
  {
    id: 'cet4',
    name: '英语四级词汇',
    tag: 'CET-4',
    file: 'cet4.json',
    description: '大学英语四级词汇，按单元分组，每单元 50 词',
    defaultInitUnitIndex: 0,
  },
  {
    id: 'cet6',
    name: '英语六级词汇',
    tag: 'CET-6',
    file: '',
    description: '大学英语六级词汇，按单元分组，每单元 50 词',
    defaultInitUnitIndex: 0,
  },
]

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function errText(e: unknown): string {
  if (e instanceof Error && e.message) return e.message
  return typeof e === 'string' && e ? e : '未知错误'
}

// ---------- 校验 ----------

/** 校验 manifest.json：非法条目跳过并记录告警，不影响其余词库 */
export function parseManifest(raw: unknown): ManifestLoadResult {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.dicts)
      ? raw.dicts
      : null
  if (!list) throw new DictLoadError('词库索引 manifest.json 格式错误：缺少 dicts 数组')

  const dicts: DictManifestEntry[] = []
  const warnings: string[] = []
  const seen = new Set<string>()

  list.forEach((item, i) => {
    if (!isRecord(item)) {
      warnings.push(`manifest.dicts[${i}] 不是对象，已跳过`)
      return
    }
    const id = str(item.id).toLowerCase()
    const name = str(item.name)
    const file = str(item.file)
    if (!id || !name || !file) {
      warnings.push(`manifest.dicts[${i}] 缺少 id / name / file，已跳过`)
      return
    }
    if (seen.has(id)) {
      warnings.push(`manifest.dicts[${i}] 词库 id「${id}」重复，已跳过`)
      return
    }
    seen.add(id)
    const idxRaw = item.defaultInitUnitIndex
    const idx = typeof idxRaw === 'number' && Number.isFinite(idxRaw) ? Math.max(0, Math.floor(idxRaw)) : 0
    dicts.push({
      id,
      name,
      tag: str(item.tag),
      file,
      description: str(item.description),
      defaultInitUnitIndex: idx,
    })
  })

  if (!dicts.length) throw new DictLoadError('词库索引 manifest.json 中没有可用的词库条目')
  return { dicts, warnings }
}

/**
 * 校验单个词库包（统一 Schema）：
 * { bookTitle, units: [{ id, name, words: [{ word, phonetic, meaning, example, example_trans }] }] }
 * 缺字段时抛出带具体位置的 DictLoadError，便于定位是哪个词库、哪个单元、第几个单词出错。
 */
export function parseDictPack(raw: unknown, name = '词库'): DictPack {
  const label = `词库「${name}」`
  if (!isRecord(raw)) throw new DictLoadError(`${label}格式错误：顶层应为对象`)

  const bookTitle = str(raw.bookTitle)
  if (!bookTitle) throw new DictLoadError(`${label}格式错误：缺少 bookTitle 字段`)
  if (!Array.isArray(raw.units)) throw new DictLoadError(`${label}格式错误：缺少 units 数组`)

  const units: DictUnit[] = []
  raw.units.forEach((u, ui) => {
    const where = `units[${ui}]`
    if (!isRecord(u)) throw new DictLoadError(`${label}格式错误：${where} 不是对象`)
    const id = str(u.id)
    const unitName = str(u.name)
    if (!id) throw new DictLoadError(`${label}格式错误：${where} 缺少 id 字段`)
    if (!unitName) throw new DictLoadError(`${label}格式错误：${where} 缺少 name 字段`)
    if (!Array.isArray(u.words)) throw new DictLoadError(`${label}格式错误：${where}（${unitName}）缺少 words 数组`)

    const words: DictWord[] = []
    u.words.forEach((w, wi) => {
      const wWhere = `${where}.words[${wi}]`
      if (!isRecord(w)) throw new DictLoadError(`${label}格式错误：${wWhere} 不是对象`)
      const word = str(w.word)
      if (!word) throw new DictLoadError(`${label}格式错误：${wWhere} 缺少 word 字段`)
      if (typeof w.meaning !== 'string') {
        throw new DictLoadError(`${label}格式错误：${wWhere}（${word}）缺少 meaning 字段`)
      }
      words.push({
        word,
        phonetic: str(w.phonetic),
        meaning: w.meaning.trim(),
        example: str(w.example),
        example_trans: str(w.example_trans),
      })
    })
    units.push({ id, name: unitName, words })
  })

  if (!units.length) throw new DictLoadError(`${label}没有可用的单元（units 为空）`)
  return { bookTitle, units }
}

// ---------- 本地种子词库（离线兜底） ----------

function dictBase(): string {
  const base = import.meta.env.BASE_URL || '/'
  return `${base.endsWith('/') ? base : `${base}/`}dict/`
}

function resolveDictUrl(file: string): string {
  if (/^(https?:)?\/\//i.test(file) || file.startsWith('/')) return file
  return dictBase() + file.replace(/^\.?\//, '')
}

const LOCAL_TIMEOUT_MS = 20000

async function fetchJson(url: string, label: string): Promise<unknown> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), LOCAL_TIMEOUT_MS)
  try {
    let res: Response
    try {
      res = await fetch(url, { cache: 'no-cache', signal: ctrl.signal })
    } catch (e) {
      const aborted = ctrl.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')
      throw new DictLoadError(`${label}加载失败：${aborted ? '请求超时' : `网络不可用（${errText(e)}）`}`)
    }
    if (!res.ok) throw new DictLoadError(`${label}加载失败：HTTP ${res.status}`)
    let text: string
    try {
      text = await res.text()
    } catch (e) {
      if (ctrl.signal.aborted) throw new DictLoadError(`${label}加载失败：请求超时`)
      throw new DictLoadError(`${label}加载失败：读取响应失败（${errText(e)}）`)
    }
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new DictLoadError(`${label}不是有效的 JSON，请检查文件格式`)
    }
  } finally {
    clearTimeout(timer)
  }
}

function toDictError(e: unknown, label: string): DictLoadError {
  if (e instanceof DictLoadError) return e
  return new DictLoadError(`${label}加载失败：${errText(e)}`)
}

let localManifestPromise: Promise<ManifestLoadResult> | null = null
const localPackCache = new Map<string, Promise<DictPack>>()

function loadLocalManifest(force = false): Promise<ManifestLoadResult> {
  if (force || !localManifestPromise) {
    const label = '本地词库索引 manifest.json'
    localManifestPromise = fetchJson(resolveDictUrl('manifest.json'), label)
      .then((raw) => parseManifest(raw))
      .catch((e: unknown) => {
        localManifestPromise = null
        throw toDictError(e, label)
      })
  }
  return localManifestPromise
}

function loadLocalPack(entry: DictManifestEntry, force = false): Promise<DictPack> {
  const cached = localPackCache.get(entry.id)
  if (cached && !force) return cached
  const label = `本地词库「${entry.name}」`
  const p = fetchJson(resolveDictUrl(entry.file), label)
    .then((raw) => parseDictPack(raw, entry.name))
    .catch((e: unknown) => {
      localPackCache.delete(entry.id)
      throw toDictError(e, label)
    })
  localPackCache.set(entry.id, p)
  return p
}

/** 云端不可用时，按 id 加载 public/dict 下的种子词库；没有本地副本返回 null */
async function loadLocalFallbackPack(entry: DictManifestEntry): Promise<DictPack | null> {
  if (!entry.file) return null
  try {
    const manifest = await loadLocalManifest()
    const localEntry = manifest.dicts.find((d) => d.id === entry.id)
    if (!localEntry) return null
    const pack = await loadLocalPack(localEntry)
    // 词本名与云端 dict_title 保持一致，避免云端恢复后出现同名不同书的词本
    return { ...pack, bookTitle: entry.name }
  } catch (e) {
    console.warn('[VocabFlow][dict] 本地兜底词库加载失败', e)
    return null
  }
}

function countWords(pack: DictPack): number {
  return pack.units.reduce((n, u) => n + u.words.length, 0)
}

function fallbackWarning(cloudMessage: string, pack: DictPack): string {
  return `${cloudMessage}，已回退到本地种子词库（共 ${countWords(pack)} 词，非全量）`
}

function noFallbackError(cloudMessage: string, entry: DictManifestEntry): DictLoadError {
  return new DictLoadError(
    entry.file
      ? `${cloudMessage}；本地种子词库也无法加载，请检查网络后重试`
      : `${cloudMessage}；该词库暂无本地离线副本，请检查网络后重试`,
    entry.id,
  )
}

// ---------- 云端词库加载 ----------

interface CloudWordRow {
  unit_name: string | null
  word: string | null
  phonetic: string | null
  meaning: string | null
  example: string | null
  example_trans: string | null
  sort_order: number | null
}

function rowToWord(r: CloudWordRow): DictWord {
  return {
    word: str(r.word),
    phonetic: str(r.phonetic),
    meaning: str(r.meaning),
    example: str(r.example),
    example_trans: str(r.example_trans),
  }
}

/** 按 Unit 中的数字自然排序（Unit 2 在 Unit 10 之前） */
export function compareUnitName(a: string, b: string): number {
  const na = Number(a.match(/\d+/)?.[0] ?? NaN)
  const nb = Number(b.match(/\d+/)?.[0] ?? NaN)
  const ha = Number.isFinite(na)
  const hb = Number.isFinite(nb)
  if (ha && hb && na !== nb) return na - nb
  if (ha !== hb) return ha ? -1 : 1
  return a.localeCompare(b, 'zh-CN', { numeric: true })
}

function makeUnitId(dictCode: string, unitName: string, fallbackIndex: number): string {
  const num = unitName.match(/\d+/)?.[0]
  return `${dictCode}-u${num !== undefined ? Number(num) : fallbackIndex + 1}`
}

interface CloudPageResult {
  rows: unknown[]
  /** Prefer: count=exact 时从 Content-Range 解析出的总行数；未返回时为 null */
  total: number | null
}

function parseContentRangeTotal(header: string | null): number | null {
  if (!header) return null
  const m = header.match(/\/(\d+)\s*$/)
  return m ? Number(m[1]) : null
}

async function cloudFetchPage(
  path: string,
  from: number,
  to: number,
  label: string,
  withCount = false,
): Promise<CloudPageResult> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), CLOUD_TIMEOUT_MS)
  const isAborted = () => ctrl.signal.aborted
  try {
    let res: Response
    try {
      res = await fetch(`${CLOUD_URL}/rest/v1/${path}`, {
        headers: {
          apikey: CLOUD_KEY,
          Authorization: `Bearer ${CLOUD_KEY}`,
          Accept: 'application/json',
          'Range-Unit': 'items',
          Range: `${from}-${to}`,
          ...(withCount ? { Prefer: 'count=exact' } : {}),
        },
        signal: ctrl.signal,
      })
    } catch (e) {
      const aborted = isAborted() || (e instanceof DOMException && e.name === 'AbortError')
      throw new DictLoadError(`${label}：${aborted ? '请求超时' : `网络不可用（${errText(e)}）`}`)
    }
    // 请求范围超出末尾时 PostgREST 返回 416
    if (res.status === 416) return { rows: [], total: parseContentRangeTotal(res.headers.get('Content-Range')) }
    if (!res.ok) {
      let detail = ''
      try {
        detail = (await res.text()).replace(/\s+/g, ' ').trim().slice(0, 160)
      } catch {
        // 忽略读取错误
      }
      throw new DictLoadError(`${label}：云端返回 HTTP ${res.status}${detail ? `（${detail}）` : ''}`)
    }
    let data: unknown
    try {
      // 读响应体同样受超时约束
      data = await res.json()
    } catch {
      if (isAborted()) throw new DictLoadError(`${label}：请求超时`)
      throw new DictLoadError(`${label}：云端返回的不是有效的 JSON`)
    }
    if (!Array.isArray(data)) throw new DictLoadError(`${label}：云端返回的数据格式异常`)
    return { rows: data, total: parseContentRangeTotal(res.headers.get('Content-Range')) }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 用 Range 头分页拉取：第一页带 Prefer: count=exact 拿总数，其余页并发拉取（上限 CLOUD_CONCURRENCY）
 * 后按页序合并；服务端未返回总数时退回逐页串行。
 */
async function fetchAllCloudRows<T>(path: string, label: string): Promise<T[]> {
  const first = await cloudFetchPage(path, 0, CLOUD_PAGE_SIZE - 1, label, true)
  const firstBatch = first.rows as T[]
  if (!firstBatch.length) return []
  if (firstBatch.length < CLOUD_PAGE_SIZE) return firstBatch

  const total = first.total
  if (total === null) {
    const rows = [...firstBatch]
    let offset = firstBatch.length
    for (let page = 1; page < CLOUD_MAX_PAGES; page++) {
      const res = await cloudFetchPage(path, offset, offset + CLOUD_PAGE_SIZE - 1, label)
      const batch = res.rows as T[]
      if (!batch.length) return rows
      rows.push(...batch)
      offset += batch.length
      if (batch.length < CLOUD_PAGE_SIZE) return rows
    }
    throw new DictLoadError(`${label}：数据量超过分页上限（${CLOUD_MAX_PAGES * CLOUD_PAGE_SIZE} 行），已中止`)
  }

  const totalPages = Math.ceil(total / CLOUD_PAGE_SIZE)
  if (totalPages <= 1) return firstBatch
  if (totalPages > CLOUD_MAX_PAGES) {
    throw new DictLoadError(`${label}：数据量超过分页上限（${CLOUD_MAX_PAGES * CLOUD_PAGE_SIZE} 行），已中止`)
  }
  const pages: T[][] = new Array(totalPages)
  pages[0] = firstBatch
  let nextPage = 1
  const worker = async () => {
    for (;;) {
      const idx = nextPage++
      if (idx >= totalPages) return
      const from = idx * CLOUD_PAGE_SIZE
      const res = await cloudFetchPage(path, from, from + CLOUD_PAGE_SIZE - 1, label)
      pages[idx] = res.rows as T[]
    }
  }
  const workerCount = Math.min(CLOUD_CONCURRENCY, totalPages - 1)
  await Promise.all(Array.from({ length: workerCount }, worker))
  const rows: T[] = []
  for (const batch of pages) if (batch?.length) rows.push(...batch)
  return rows
}

function cloudSelectWords(dictCode: string): string {
  // 次级排序 word.asc 保证 sort_order 并列的行跨页顺序稳定，避免分页漏行/重复
  return `dict_words?select=unit_name,word,phonetic,meaning,example,example_trans,sort_order&dict_code=eq.${encodeURIComponent(dictCode)}&order=sort_order.asc,word.asc`
}

function buildUnits(dictCode: string, rows: CloudWordRow[]): DictUnit[] {
  const byUnit = new Map<string, DictWord[]>()
  for (const r of rows) {
    const w = rowToWord(r)
    if (!w.word) continue
    const name = str(r.unit_name) || 'Unit 1'
    const list = byUnit.get(name)
    if (list) list.push(w)
    else byUnit.set(name, [w])
  }
  return [...byUnit.keys()]
    .sort(compareUnitName)
    .map((name, i) => ({ id: makeUnitId(dictCode, name, i), name, words: byUnit.get(name) ?? [] }))
}

async function fetchCloudPack(entry: DictManifestEntry): Promise<DictPack> {
  const label = `词库「${entry.name}」云端加载失败`
  const rows = await fetchAllCloudRows<CloudWordRow>(cloudSelectWords(entry.id), label)
  const units = buildUnits(entry.id, rows)
  if (!units.length) throw new DictLoadError(`${label}：云端没有返回任何单词（dict_code=${entry.id}）`)
  return { bookTitle: entry.name, units }
}

async function fetchCloudOutline(entry: DictManifestEntry): Promise<DictOutline> {
  const label = `词库「${entry.name}」云端加载失败`
  const path = `dict_words?select=unit_name,sort_order,word&dict_code=eq.${encodeURIComponent(entry.id)}&order=unit_name.asc,sort_order.asc,word.asc`
  const rows = await fetchAllCloudRows<{ unit_name: string | null }>(path, label)
  const counts = new Map<string, number>()
  for (const r of rows) {
    const name = str(r.unit_name)
    if (!name) continue
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  const units: DictUnitSummary[] = [...counts.entries()]
    .sort((a, b) => compareUnitName(a[0], b[0]))
    .map(([name, wordCount], i) => ({ id: makeUnitId(entry.id, name, i), name, wordCount }))
  if (!units.length) throw new DictLoadError(`${label}：云端没有返回任何单元（dict_code=${entry.id}）`)
  return { bookTitle: entry.name, units, source: 'cloud', warning: '' }
}

async function fetchCloudUnit(entry: DictManifestEntry, unitName: string): Promise<DictUnit> {
  const label = `词库「${entry.name}」${unitName} 云端加载失败`
  const path = `${cloudSelectWords(entry.id)}&unit_name=eq.${encodeURIComponent(unitName)}`
  const rows = await fetchAllCloudRows<CloudWordRow>(path, label)
  const words = rows.map(rowToWord).filter((w) => w.word)
  if (!words.length) throw new DictLoadError(`${label}：云端没有返回任何单词`)
  return { id: makeUnitId(entry.id, unitName, 0), name: unitName, words }
}

function outlineFromPack(pack: DictPack): DictUnitSummary[] {
  return pack.units.map((u) => ({ id: u.id, name: u.name, wordCount: u.words.length }))
}

// ---------- 对外加载接口（云端优先，失败回退本地种子） ----------

/** 词库列表：固定三套云端词库（english2 / cet4 / cet6） */
export function loadDictList(): Promise<ManifestLoadResult> {
  return Promise.resolve({ dicts: CLOUD_DICTS, warnings: [] })
}

const outlineCache = new Map<string, Promise<DictOutline>>()
const unitCache = new Map<string, Promise<DictUnitResult>>()
const packCache = new Map<string, Promise<DictPackResult>>()

function cacheOrLoad<T extends { source: DictSource }>(
  cache: Map<string, Promise<T>>,
  key: string,
  force: boolean,
  load: () => Promise<T>,
): Promise<T> {
  const cached = cache.get(key)
  if (cached && !force) return cached
  const p = load()
  cache.set(key, p)
  p.then(
    (r) => {
      // 只有仍是当前缓存项时才删除，避免旧请求的清理误删强制刷新后的新 Promise
      if (cache.get(key) === p && r.source !== 'cloud') cache.delete(key)
    },
    () => {
      if (cache.get(key) === p) cache.delete(key)
    },
  )
  return p
}

/** 单元列表（仅单元名与词数，按 Unit 数字排序）；云端失败时回退本地种子词库 */
export function loadDictOutline(entry: DictManifestEntry, force = false): Promise<DictOutline> {
  return cacheOrLoad(outlineCache, entry.id, force, async () => {
    try {
      return await fetchCloudOutline(entry)
    } catch (e) {
      const cloudErr = toDictError(e, `词库「${entry.name}」云端加载`)
      const local = await loadLocalFallbackPack(entry)
      if (!local) throw noFallbackError(cloudErr.message, entry)
      return {
        bookTitle: local.bookTitle,
        units: outlineFromPack(local),
        source: 'local' as const,
        warning: fallbackWarning(cloudErr.message, local),
      }
    }
  })
}

/** 单个单元的单词（order by sort_order）；云端失败时回退本地种子词库 */
export function loadDictUnit(entry: DictManifestEntry, unitName: string, force = false): Promise<DictUnitResult> {
  return cacheOrLoad(unitCache, `${entry.id}::${unitName}`, force, async () => {
    try {
      const unit = await fetchCloudUnit(entry, unitName)
      return { unit, bookTitle: entry.name, source: 'cloud' as const, warning: '' }
    } catch (e) {
      const cloudErr = toDictError(e, `词库「${entry.name}」云端加载`)
      const local = await loadLocalFallbackPack(entry)
      if (!local) throw noFallbackError(cloudErr.message, entry)
      const unit = local.units.find((u) => u.name === unitName)
      if (!unit) {
        throw new DictLoadError(`${cloudErr.message}；本地种子词库中也没有 ${unitName}`, entry.id)
      }
      return {
        unit,
        bookTitle: local.bookTitle,
        source: 'local' as const,
        warning: fallbackWarning(cloudErr.message, local),
      }
    }
  })
}

/** 整套词库（全部分页拉取）；云端失败时回退本地种子词库 */
export function loadDictPack(entry: DictManifestEntry, force = false): Promise<DictPackResult> {
  return cacheOrLoad(packCache, entry.id, force, async () => {
    try {
      const pack = await fetchCloudPack(entry)
      return { pack, source: 'cloud' as const, warning: '' }
    } catch (e) {
      const cloudErr = toDictError(e, `词库「${entry.name}」云端加载`)
      const local = await loadLocalFallbackPack(entry)
      if (!local) throw noFallbackError(cloudErr.message, entry)
      return { pack: local, source: 'local' as const, warning: fallbackWarning(cloudErr.message, local) }
    }
  })
}

// ---------- 偏好与首次引导标记 ----------

export function getPreferredDictId(): string {
  try {
    return (localStorage.getItem(PREFERRED_KEY) ?? '').trim().toLowerCase()
  } catch {
    return ''
  }
}

export function setPreferredDictId(id: string): void {
  try {
    localStorage.setItem(PREFERRED_KEY, id)
  } catch {
    // 隐私模式下忽略
  }
}

export function isSpaceOnboarded(spaceId: string): boolean {
  try {
    return localStorage.getItem(ONBOARDED_PREFIX + spaceId) === '1'
  } catch {
    return false
  }
}

export function markSpaceOnboarded(spaceId: string): void {
  try {
    localStorage.setItem(ONBOARDED_PREFIX + spaceId, '1')
  } catch {
    // 隐私模式下忽略
  }
}

// ---------- 辅助 ----------

/** 取默认初始化单元（下标越界时回退到最后一个单元） */
export function pickInitUnit(pack: DictPack, defaultIndex: number): DictUnit | null {
  if (!pack.units.length) return null
  const idx = Math.min(Math.max(0, Math.floor(defaultIndex) || 0), pack.units.length - 1)
  return pack.units[idx] ?? pack.units[0]
}

export function toNewWordInputs(words: DictWord[]): NewWordInput[] {
  return words.map((w) => ({
    word: w.word,
    meaning: w.meaning,
    phonetic: w.phonetic || undefined,
    example: w.example || undefined,
    exampleTrans: w.example_trans || undefined,
  }))
}

export function wordKey(word: string): string {
  return word.trim().toLowerCase()
}
