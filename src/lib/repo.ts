import type { SupabaseClient } from '@supabase/supabase-js'
import { db } from './db'
import { getSpaceClient } from './supabase'
import type { WordBook, WordItem, WordStatus } from '../types'

/** Supabase upsert 单次最多条数，超出自动分批 */
export const WRITE_BATCH_SIZE = 500

/** PostgREST 单次默认最多返回 1000 行，必须用 Range 分页拉全 */
const READ_PAGE_SIZE = 1000
const READ_MAX_PAGES = 200
/** 并发拉取页数上限，避免打爆免费档数据库连接 */
const READ_CONCURRENCY = 5

/** 列表/统计场景用到的列（不含例句等长文本，显著减小响应体） */
const WORD_LIST_COLUMNS =
  'id,book_id,word,phonetic,meaning,status,repetition,interval,next_review_at,wrong_count'
/** 完整单词列（导出等需要例句的场景） */
const WORD_FULL_COLUMNS =
  'id,book_id,word,phonetic,meaning,status,repetition,interval,next_review_at,wrong_count,example,example_trans'
/** 例句按需加载时只查这三列 */
const WORD_EXAMPLE_COLUMNS = 'id,example,example_trans'
const BOOK_COLUMNS = 'id,space_id,name,created_at'

export interface RepoStatus {
  syncing: boolean
  online: boolean
  lastError: string
  lastSyncAt: number
  /** 待同步到云端的离线操作数 */
  pending: number
  /** 因数据本身非法而无法同步、已移入死信的离线操作数 */
  deadLetters: number
}

type PendingOp =
  | { t: 'book.upsert'; book: WordBook }
  | { t: 'book.delete'; bookId: string }
  | { t: 'word.upsert'; words: WordItem[] }
  | { t: 'word.delete'; wordId: string }

interface BookRow {
  id: string
  space_id: string
  name: string
  created_at: string | number | null
}

interface WordRow {
  id: string
  space_id?: string
  book_id: string
  word: string
  phonetic?: string | null
  meaning?: string | null
  example?: string | null
  example_trans?: string | null
  status?: string | null
  repetition?: number | null
  interval?: number | null
  next_review_at?: string | number | null
  wrong_count?: number | null
  updated_at?: string | number | null
}

interface WordExampleRow {
  id: string
  example: string | null
  example_trans: string | null
}

export interface WordExamplePatch {
  example?: string
  exampleTrans?: string
}

let status: RepoStatus = {
  syncing: false,
  online: true,
  lastError: '',
  lastSyncAt: 0,
  pending: 0,
  deadLetters: 0,
}
const listeners = new Set<(s: RepoStatus) => void>()

export function getRepoStatus(): RepoStatus {
  return status
}

export function onRepoStatus(fn: (s: RepoStatus) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function patch(p: Partial<RepoStatus>) {
  status = { ...status, ...p }
  for (const fn of listeners) fn(status)
}

function markOk() {
  patch({ syncing: false, online: true, lastError: '', lastSyncAt: Date.now() })
}

/** 网络层异常（fetch 失败、超时）没有 PostgREST 错误码；有错误码说明请求到达了服务端 */
function isNetworkError(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code
  if (typeof code === 'string' && code) return false
  if (e instanceof Error) {
    if (e.name === 'AbortError' || e.name === 'TimeoutError') return true
    return /failed to fetch|fetch failed|load failed|networkerror|network request failed|timeout|timed out/i.test(e.message)
  }
  return false
}

/**
 * 数据/权限类错误（非法值、约束冲突、表或列不存在、无权限）重试也不会成功，
 * 应移入死信跳过，避免堵住队列；连接、限流、服务端临时故障仍按可重试处理。
 */
function isPermanentError(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code
  if (typeof code !== 'string' || !code) return false
  return /^(22|23|28|42|PGRST[123])/.test(code)
}

function markErr(e: unknown) {
  patch({ syncing: false, online: !isNetworkError(e), lastError: errMsg(e) })
}

function errMsg(e: unknown): string {
  if (!e) return '未知错误'
  if (typeof e === 'string') return e
  if (e instanceof Error) return e.message
  const msg = (e as { message?: unknown }).message
  return typeof msg === 'string' && msg ? msg : '未知错误'
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

// 兼容时间列为 timestamptz（ISO 字符串）或 bigint（毫秒数）两种建表方式，且各列可能不同：
// 读时按列自适应，写时沿用读到的格式；空表首次写入按默认格式，类型报错时纠正一次后重试
type TsColumn = 'created_at' | 'next_review_at' | 'updated_at'
type TsFormat = 'iso' | 'number'
const tsFormat: Record<TsColumn, TsFormat | null> = { created_at: null, next_review_at: null, updated_at: null }

function detectTsFormat(row: object) {
  const r = row as Record<string, unknown>
  for (const key of ['created_at', 'next_review_at', 'updated_at'] as const) {
    const v = r[key]
    if (typeof v === 'number' && Number.isFinite(v)) tsFormat[key] = 'number'
    else if (typeof v === 'string' && v) tsFormat[key] = /^\d+$/.test(v) ? 'number' : 'iso'
  }
}

function tsFormatOf(col: TsColumn): TsFormat {
  return tsFormat[col] ?? (col === 'next_review_at' ? 'number' : 'iso')
}

/** 根据数据库类型报错翻转对应时间列的格式，成功翻转返回 true（只纠正一次） */
function flipTsFormatFromError(err: unknown): boolean {
  const msg = errMsg(err)
  if (/invalid input syntax for type bigint/i.test(msg)) {
    for (const col of ['next_review_at', 'updated_at', 'created_at'] as const) {
      if (tsFormatOf(col) === 'iso') {
        tsFormat[col] = 'number'
        return true
      }
    }
  } else if (/date\/time field value out of range|invalid input syntax for type timestamp/i.test(msg)) {
    for (const col of ['next_review_at', 'updated_at', 'created_at'] as const) {
      if (tsFormatOf(col) === 'number') {
        tsFormat[col] = 'iso'
        return true
      }
    }
  }
  return false
}

function toMs(v: unknown, fallback: number = Date.now()): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v) {
    const parsed = Date.parse(v)
    if (!Number.isNaN(parsed)) return parsed
    const num = Number(v)
    if (Number.isFinite(num)) return num
  }
  return fallback
}

function fromMs(ms: number, col: TsColumn): string | number {
  return tsFormatOf(col) === 'number' ? ms : new Date(ms).toISOString()
}

function bookFromRow(r: BookRow, wordCount = 0): WordBook {
  detectTsFormat(r)
  return { id: r.id, name: r.name ?? '', createdAt: toMs(r.created_at), wordCount }
}

function bookToRow(spaceId: string, b: WordBook): BookRow {
  return { id: b.id, space_id: spaceId, name: b.name, created_at: fromMs(b.createdAt, 'created_at') }
}

function wordFromRow(r: WordRow): WordItem {
  detectTsFormat(r)
  const status: WordStatus = r.status === 'learning' || r.status === 'mastered' ? r.status : 'new'
  return {
    id: r.id,
    bookId: r.book_id,
    word: r.word ?? '',
    phonetic: r.phonetic ?? undefined,
    meaning: r.meaning ?? '',
    example: r.example ?? undefined,
    exampleTrans: r.example_trans ?? undefined,
    status,
    repetition: Number(r.repetition) || 0,
    interval: Number(r.interval) || 0,
    nextReviewAt: toMs(r.next_review_at),
    wrongCount: Number(r.wrong_count) || 0,
  }
}

/** 列表查询不含例句，写入缓存前把缓存里已有的例句补回去，避免覆盖丢失 */
function mergeCachedExamples(word: WordItem, cached?: WordItem): WordItem {
  if (!cached) return word
  if (word.example === undefined && cached.example !== undefined) word.example = cached.example
  if (word.exampleTrans === undefined && cached.exampleTrans !== undefined) word.exampleTrans = cached.exampleTrans
  return word
}

function wordToRow(spaceId: string, w: WordItem): WordRow {
  return {
    id: w.id,
    space_id: spaceId,
    book_id: w.bookId,
    word: w.word,
    phonetic: w.phonetic ?? null,
    meaning: w.meaning ?? '',
    example: w.example ?? null,
    example_trans: w.exampleTrans ?? null,
    status: w.status,
    repetition: w.repetition,
    interval: w.interval,
    next_review_at: fromMs(w.nextReviewAt, 'next_review_at'),
    wrong_count: w.wrongCount,
    updated_at: fromMs(Date.now(), 'updated_at'),
  }
}

function check(res: { error: unknown }): void {
  if (res.error) throw res.error
}

interface PageResult<T> {
  data: T[] | null
  error: { code?: string } | null
  status?: number
  count?: number | null
}

type PageQuery<T> = (from: number, to: number, opts?: { count?: boolean }) => PromiseLike<PageResult<T>>

function selectOptions(opts?: { count?: boolean }): { count: 'exact' } | undefined {
  return opts?.count ? { count: 'exact' } : undefined
}

/**
 * 分页拉取全部行：第一页带 count=exact 拿总数，其余页并发拉取（上限 READ_CONCURRENCY），
 * 最后按页序合并。服务端未返回总数时退回逐页串行。
 * 请求范围超出末尾时 PostgREST 返回 416（PGRST103），视为空页。
 */
async function fetchAllPages<T>(page: PageQuery<T>): Promise<T[]> {
  const first = await page(0, READ_PAGE_SIZE - 1, { count: true })
  if (first.error) {
    if (first.status === 416 || first.error.code === 'PGRST103') return []
    throw first.error
  }
  const firstBatch = first.data ?? []
  if (!firstBatch.length) return []

  const total = typeof first.count === 'number' ? first.count : null
  if (firstBatch.length < READ_PAGE_SIZE || total === null) return firstBatch

  const totalPages = Math.ceil(total / READ_PAGE_SIZE)
  if (totalPages <= 1) return firstBatch
  if (totalPages > READ_MAX_PAGES) {
    throw new Error(`读取数据超过分页上限（${READ_MAX_PAGES * READ_PAGE_SIZE} 行），已中止`)
  }

  const pages: T[][] = new Array(totalPages)
  pages[0] = firstBatch
  let nextPage = 1
  const worker = async () => {
    for (;;) {
      const idx = nextPage++
      if (idx >= totalPages) return
      const from = idx * READ_PAGE_SIZE
      const res = await page(from, from + READ_PAGE_SIZE - 1)
      if (res.error) {
        // 拉取期间数据被删减导致末尾页越界，按空页处理
        if (res.status === 416 || res.error.code === 'PGRST103') {
          pages[idx] = []
          continue
        }
        throw res.error
      }
      pages[idx] = res.data ?? []
    }
  }
  const workerCount = Math.min(READ_CONCURRENCY, totalPages - 1)
  await Promise.all(Array.from({ length: workerCount }, worker))

  const rows: T[] = []
  for (const batch of pages) if (batch?.length) rows.push(...batch)
  return rows
}

async function upsertBook(sb: SupabaseClient, spaceId: string, book: WordBook): Promise<void> {
  let res = await sb.from('word_books').upsert(bookToRow(spaceId, book), { onConflict: 'id' })
  if (res.error && flipTsFormatFromError(res.error)) {
    res = await sb.from('word_books').upsert(bookToRow(spaceId, book), { onConflict: 'id' })
  }
  check(res)
}

async function upsertWordsChunk(sb: SupabaseClient, spaceId: string, chunk: WordItem[]): Promise<void> {
  let res = await sb.from('words').upsert(chunk.map((w) => wordToRow(spaceId, w)), { onConflict: 'id' })
  if (res.error && flipTsFormatFromError(res.error)) {
    res = await sb.from('words').upsert(chunk.map((w) => wordToRow(spaceId, w)), { onConflict: 'id' })
  }
  check(res)
}

async function runCloud(spaceId: string, op: PendingOp): Promise<void> {
  const sb = getSpaceClient(spaceId)
  if (!sb) return
  switch (op.t) {
    case 'book.upsert':
      await upsertBook(sb, spaceId, op.book)
      return
    case 'book.delete':
      check(await sb.from('words').delete().eq('space_id', spaceId).eq('book_id', op.bookId))
      check(await sb.from('word_books').delete().eq('space_id', spaceId).eq('id', op.bookId))
      return
    case 'word.upsert':
      for (let i = 0; i < op.words.length; i += WRITE_BATCH_SIZE) {
        await upsertWordsChunk(sb, spaceId, op.words.slice(i, i + WRITE_BATCH_SIZE))
      }
      return
    case 'word.delete':
      check(await sb.from('words').delete().eq('space_id', spaceId).eq('id', op.wordId))
      return
  }
}

// ---------- 队列串行化 ----------
// 离线队列是 IndexedDB 里的数组，读-改-写必须串行，否则并发写会互相覆盖、丢操作；
// 所有写队列、重放队列的操作都经过这条 Promise 链，保证按调用顺序执行。
let queueChain: Promise<unknown> = Promise.resolve()
/** 每次本地写操作自增，用于判断云端拉取期间是否发生过写入（避免旧快照覆盖新缓存） */
let mutationSeq = 0

function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queueChain.then(fn, fn)
  queueChain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

async function addDead(spaceId: string, op: PendingOp): Promise<number> {
  const dead = await db.getDead<PendingOp>(spaceId)
  dead.push(plain(op))
  await db.setDead(spaceId, dead)
  patch({ deadLetters: dead.length })
  return dead.length
}

async function enqueueLocked(spaceId: string, op: PendingOp): Promise<void> {
  const list = await db.getPending<PendingOp>(spaceId)
  list.push(plain(op))
  await db.setPending(spaceId, list)
  patch({ pending: list.length })
}

/** 依次重放离线期间积压的操作；遇到不可重试的错误移入死信继续后面的操作，全部处理完返回 true */
async function flushLocked(spaceId: string, includeDead = false): Promise<boolean> {
  const sb = getSpaceClient(spaceId)
  if (!sb) return true
  let list = await db.getPending<PendingOp>(spaceId)
  // 同步持久化的死信数量，刷新页面后也能在界面上看到上次遗留的死信
  const dead = await db.getDead<PendingOp>(spaceId)
  if (status.deadLetters !== dead.length) patch({ deadLetters: dead.length })
  if (includeDead && dead.length) {
    list = [...dead, ...list]
    await db.setDead(spaceId, [])
    await db.setPending(spaceId, list)
    patch({ deadLetters: 0 })
  }
  if (!list.length) {
    patch({ pending: 0 })
    return true
  }
  patch({ syncing: true, pending: list.length })
  let skipped = 0
  let skipMsg = ''
  while (list.length) {
    try {
      await runCloud(spaceId, list[0])
    } catch (e) {
      if (isPermanentError(e)) {
        const deadCount = await addDead(spaceId, list[0])
        list = list.slice(1)
        await db.setPending(spaceId, list)
        skipped++
        skipMsg = errMsg(e)
        patch({ pending: list.length, deadLetters: deadCount })
        continue
      }
      patch({ syncing: false, pending: list.length })
      markErr(e)
      return false
    }
    list = list.slice(1)
    await db.setPending(spaceId, list)
    patch({ pending: list.length })
  }
  if (skipped) {
    patch({
      syncing: false,
      online: true,
      lastError: `已跳过 ${skipped} 条无法同步的更改（${skipMsg}）`,
      lastSyncAt: Date.now(),
    })
  } else {
    markOk()
  }
  return true
}

/** 依次重放离线期间积压的操作；全部处理完返回 true（includeDead 时连同死信一起重试） */
export function flushPending(spaceId: string, opts?: { includeDead?: boolean }): Promise<boolean> {
  return serial(() => flushLocked(spaceId, !!opts?.includeDead))
}

/** 写操作：优先直连云端；有积压或失败时写入本地队列，保证顺序与离线可用 */
async function writeLocked(spaceId: string, op: PendingOp): Promise<void> {
  const sb = getSpaceClient(spaceId)
  if (!sb) return
  mutationSeq++
  const pending = await db.getPending<PendingOp>(spaceId)
  if (pending.length) {
    pending.push(plain(op))
    await db.setPending(spaceId, pending)
    patch({ pending: pending.length })
    await flushLocked(spaceId)
    return
  }
  patch({ syncing: true })
  try {
    await runCloud(spaceId, op)
    markOk()
  } catch (e) {
    markErr(e)
    if (isPermanentError(e)) {
      await addDead(spaceId, op)
    } else {
      await enqueueLocked(spaceId, op)
    }
  }
}

function write(spaceId: string, op: PendingOp): Promise<void> {
  return serial(() => writeLocked(spaceId, op))
}

/** 拉取前先清空队列；仍有待同步操作时返回 false，调用方不得用云端快照覆盖本地缓存 */
async function drainBeforePull(spaceId: string): Promise<boolean> {
  if (!(await flushPending(spaceId))) return false
  return (await db.getPending<PendingOp>(spaceId)).length === 0
}

async function hasPending(spaceId: string): Promise<boolean> {
  return (await db.getPending<PendingOp>(spaceId)).length > 0
}

// ---------- 词本 ----------

/**
 * 该空间首次连云：云端与本地都可能有数据，按 id 并集合并，
 * 把本地独有的词本/单词补传上去，避免本地未同步数据被云端快照覆盖。
 */
async function mergeFirstSync(
  sb: SupabaseClient,
  spaceId: string,
  cloudBooks: WordBook[],
  cachedBooks: WordBook[],
): Promise<WordBook[]> {
  const cloudRows = await fetchAllPages<{ id: string }>((from, to, opts) =>
    sb
      .from('words')
      .select('id', selectOptions(opts))
      .eq('space_id', spaceId)
      .order('id', { ascending: true })
      .range(from, to),
  )
  const cloudWordIds = new Set(cloudRows.map((r) => r.id))
  const cloudBookIds = new Set(cloudBooks.map((b) => b.id))
  const merged = [...cloudBooks]
  for (const b of cachedBooks) {
    if (!cloudBookIds.has(b.id)) {
      await upsertBook(sb, spaceId, b)
      merged.push(b)
    }
    const localWords = await db.getWords(spaceId, b.id)
    const missing = localWords.filter((w) => !cloudWordIds.has(w.id))
    for (let i = 0; i < missing.length; i += WRITE_BATCH_SIZE) {
      await upsertWordsChunk(sb, spaceId, missing.slice(i, i + WRITE_BATCH_SIZE))
    }
    for (const w of missing) cloudWordIds.add(w.id)
  }
  return merged
}

export async function listBooks(spaceId: string): Promise<WordBook[]> {
  const cached = await db.getBooks(spaceId)
  const sb = getSpaceClient(spaceId)
  if (!sb) return cached
  if (!(await drainBeforePull(spaceId))) return cached
  const seq = mutationSeq
  patch({ syncing: true })
  try {
    const data = await fetchAllPages<BookRow>((from, to, opts) =>
      sb
        .from('word_books')
        .select(BOOK_COLUMNS, selectOptions(opts))
        .eq('space_id', spaceId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to),
    )
    return await serial(async () => {
      // 拉取期间发生了新的本地写入：缓存已更新，丢弃这次可能过期的快照
      if (mutationSeq !== seq || (await hasPending(spaceId))) return db.getBooks(spaceId)
      let books = data.map((r) => bookFromRow(r, cached.find((c) => c.id === r.id)?.wordCount ?? 0))
      const meta = await db.getMeta(spaceId)
      if (!meta.synced) {
        books = await mergeFirstSync(sb, spaceId, books, cached)
        await db.setMeta(spaceId, { synced: true })
      }
      await db.setBooks(spaceId, books)
      markOk()
      return books
    })
  } catch (e) {
    markErr(e)
    return cached
  }
}

export function saveBook(spaceId: string, book: WordBook): Promise<void> {
  return write(spaceId, { t: 'book.upsert', book: plain(book) })
}

export function deleteBook(spaceId: string, bookId: string): Promise<void> {
  return write(spaceId, { t: 'book.delete', bookId })
}

// ---------- 单词 ----------

export async function listWords(spaceId: string, bookId: string): Promise<WordItem[]> {
  const cached = await db.getWords(spaceId, bookId)
  const sb = getSpaceClient(spaceId)
  if (!sb) return cached
  if (!(await drainBeforePull(spaceId))) return cached
  const seq = mutationSeq
  patch({ syncing: true })
  try {
    const data = await fetchAllPages<WordRow>((from, to, opts) =>
      sb
        .from('words')
        .select(WORD_LIST_COLUMNS, selectOptions(opts))
        .eq('space_id', spaceId)
        .eq('book_id', bookId)
        .order('id', { ascending: true })
        .range(from, to),
    )
    return await serial(async () => {
      if (mutationSeq !== seq || (await hasPending(spaceId))) return db.getWords(spaceId, bookId)
      const cachedById = new Map(cached.map((w) => [w.id, w]))
      const words = data.map((r) => mergeCachedExamples(wordFromRow(r), cachedById.get(r.id)))
      // 保持本地既有的录入顺序，新出现的词排在后面
      const order = new Map(cached.map((w, i) => [w.id, i]))
      words.sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER))
      await db.setWords(spaceId, bookId, words)
      markOk()
      return words
    })
  } catch (e) {
    markErr(e)
    return cached
  }
}

/**
 * 读取当前空间全部单词。默认云端失败时回退到本地缓存；
 * strict 模式下云端不可用会抛出错误（用于导入去重等不能容忍不完整数据的场景）。
 */
class StaleReadError extends Error {}

export async function listAllWords(
  spaceId: string,
  opts?: { strict?: boolean; full?: boolean },
): Promise<WordItem[]> {
  const fallback = async (): Promise<WordItem[]> => {
    const books = await db.getBooks(spaceId)
    const out: WordItem[] = []
    for (const b of books) out.push(...(await db.getWords(spaceId, b.id)))
    return out
  }
  const sb = getSpaceClient(spaceId)
  if (!sb) return fallback()
  const drained = await drainBeforePull(spaceId)
  if (!drained) {
    if (opts?.strict) throw new Error(status.lastError || '云端不可用，无法读取完整单词列表')
    return fallback()
  }
  const seq = mutationSeq
  patch({ syncing: true })
  try {
    const columns = opts?.full ? WORD_FULL_COLUMNS : WORD_LIST_COLUMNS
    // supabase-js 的类型级 select 解析不支持联合字面量，这里显式断言
    const data = await fetchAllPages<WordRow>(
      (from, to, pageOpts) =>
        sb
          .from('words')
          .select(columns, selectOptions(pageOpts))
          .eq('space_id', spaceId)
          .order('id', { ascending: true })
          .range(from, to) as unknown as PromiseLike<PageResult<WordRow>>,
    )
    return await serial(async () => {
      if (mutationSeq !== seq || (await hasPending(spaceId))) {
        // 拉取期间发生了写入：strict 模式不能返回可能不完整的缓存，让调用方稍后重试
        if (opts?.strict) throw new StaleReadError('数据正在同步，请稍后重试')
        return fallback()
      }
      const words = data.map(wordFromRow)
      const groups = new Map<string, WordItem[]>()
      for (const w of words) {
        const group = groups.get(w.bookId)
        if (group) group.push(w)
        else groups.set(w.bookId, [w])
      }
      const books = await db.getBooks(spaceId)
      for (const b of books) {
        const prev = new Map((await db.getWords(spaceId, b.id)).map((w) => [w.id, w]))
        const list = (groups.get(b.id) ?? []).map((w) => mergeCachedExamples(w, prev.get(w.id)))
        await db.setWords(spaceId, b.id, list)
      }
      markOk()
      return words
    })
  } catch (e) {
    if (!(e instanceof StaleReadError)) markErr(e)
    if (opts?.strict) throw e
    return fallback()
  }
}

/**
 * 按需拉取例句（长字段）：传入 ids 时只查这些词（数量多时改为整本分页），不传则整本拉取。
 * 云端不可用或队列未清空时返回 null，调用方保留已有数据。
 */
export async function fetchWordExamples(
  spaceId: string,
  bookId: string,
  ids?: string[],
): Promise<Record<string, WordExamplePatch> | null> {
  const sb = getSpaceClient(spaceId)
  if (!sb) return null
  if (!(await drainBeforePull(spaceId))) return null
  try {
    const unique = ids ? [...new Set(ids)] : null
    let rows: WordExampleRow[]
    if (unique && !unique.length) return {}
    if (unique && unique.length <= 200) {
      const res = await sb
        .from('words')
        .select(WORD_EXAMPLE_COLUMNS)
        .eq('space_id', spaceId)
        .eq('book_id', bookId)
        .in('id', unique)
      check(res)
      rows = (res.data ?? []) as WordExampleRow[]
    } else {
      rows = await fetchAllPages<WordExampleRow>((from, to, opts) =>
        sb
          .from('words')
          .select(WORD_EXAMPLE_COLUMNS, selectOptions(opts))
          .eq('space_id', spaceId)
          .eq('book_id', bookId)
          .order('id', { ascending: true })
          .range(from, to),
      )
    }
    const out: Record<string, WordExamplePatch> = {}
    for (const r of rows) {
      if (r.example == null && r.example_trans == null) continue
      out[r.id] = { example: r.example ?? undefined, exampleTrans: r.example_trans ?? undefined }
    }
    markOk()
    return out
  } catch (e) {
    markErr(e)
    return null
  }
}

/** 批量写入单词（导入、编辑、复习打分），超过 500 条自动分批 upsert */
export function saveWords(spaceId: string, words: WordItem[]): Promise<void> {
  if (!words.length) return Promise.resolve()
  return write(spaceId, { t: 'word.upsert', words: plain(words) })
}

export function saveWord(spaceId: string, word: WordItem): Promise<void> {
  return saveWords(spaceId, [word])
}

export function deleteWord(spaceId: string, wordId: string): Promise<void> {
  return write(spaceId, { t: 'word.delete', wordId })
}
