import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { createBackup, type BackupFile } from '../lib/backup'
import { db } from '../lib/db'
import * as repo from '../lib/repo'
import { generateSpaceId, isValidSpaceId, normalizeSpaceId, persistSpaceId, resolveSpaceId } from '../lib/space'
import { newWord, schedule } from '../lib/srs'
import { dayKey, uid } from '../lib/utils'
import type { BookStats, DayLog, Grade, NewWordInput, WordBook, WordItem } from '../types'

const EMPTY_STATS: BookStats = { total: 0, new: 0, learning: 0, mastered: 0, due: 0 }
const EMPTY_LOG: DayLog = { reviewed: 0, correct: 0, newLearned: 0 }

function computeStats(list: WordItem[], now: number = Date.now()): BookStats {
  const s: BookStats = { total: list.length, new: 0, learning: 0, mastered: 0, due: 0 }
  for (const w of list) {
    s[w.status]++
    if (w.status !== 'new' && w.nextReviewAt <= now) s.due++
  }
  return s
}

export const useVocabStore = defineStore('vocab', () => {
  const spaceId = ref('')
  const books = ref<WordBook[]>([])
  const activeBookId = ref<string | null>(null)
  const words = ref<WordItem[]>([])
  const logs = ref<Record<string, DayLog>>({})
  const stats = ref<Record<string, BookStats>>({})
  const ready = ref(false)
  /** 每次 loadSpace 完成后自增，供外部（如首次引导）判断空间数据是否已加载完毕 */
  const loadVersion = ref(0)
  /** 新生成（首次或重置）的空间码，供界面弹出备份提醒 */
  const newSpaceId = ref('')
  /** 当前数据已加载完成的空间码，供外部判断是否可弹出首次引导 / 备份提醒 */
  const loadedSpaceId = ref('')

  const activeBook = computed(() => books.value.find((b) => b.id === activeBookId.value) ?? null)
  const activeStats = computed<BookStats>(() =>
    activeBookId.value ? (stats.value[activeBookId.value] ?? EMPTY_STATS) : EMPTY_STATS,
  )
  const todayLog = computed<DayLog>(() => logs.value[dayKey()] ?? EMPTY_LOG)
  const totalStats = computed<BookStats>(() => {
    const t = { ...EMPTY_STATS }
    for (const b of books.value) {
      const s = stats.value[b.id]
      if (!s) continue
      t.total += s.total
      t.new += s.new
      t.learning += s.learning
      t.mastered += s.mastered
      t.due += s.due
    }
    return t
  })

  let persistTimer: number | undefined
  /** 待写入缓存的单词 id → 版本号；落盘成功后才清除，失败则保留待下次重试 */
  const dirty = new Map<string, number>()
  let dirtySeq = 0
  /** 串行化落盘，保证云端 upsert 按复习/编辑顺序到达 */
  let writeChain: Promise<void> = Promise.resolve()
  /** 内存中 words 的修改版本号，后台云端刷新返回时据此丢弃过期快照 */
  let wordsRevision = 0
  /** 例句（长字段）已按需拉取的词 id，避免重复请求 */
  const examplesLoaded = new Set<string>()
  const examplesLoading = new Set<string>()

  function markDirty(id: string) {
    dirty.set(id, ++dirtySeq)
  }

  function persistWords(): Promise<void> {
    if (persistTimer !== undefined) {
      window.clearTimeout(persistTimer)
      persistTimer = undefined
    }
    const sid = spaceId.value
    const bookId = activeBookId.value
    if (!sid || !bookId) return writeChain
    const list = words.value
    const changedIds = new Map(dirty)
    const changed = changedIds.size ? list.filter((w) => changedIds.has(w.id)).map((w) => ({ ...w })) : []
    writeChain = writeChain
      .then(async () => {
        await db.setWords(sid, bookId, list)
        if (changed.length) await repo.saveWords(sid, changed)
        for (const [id, seq] of changedIds) {
          if (dirty.get(id) === seq) dirty.delete(id)
        }
      })
      .catch((e) => {
        console.warn('[VocabFlow] 本地缓存写入失败，保留待同步标记', e)
        for (const [id, seq] of changedIds) {
          if (!dirty.has(id)) dirty.set(id, seq)
        }
      })
    return writeChain
  }

  /** 批量补全（如导入时逐词写入音标/例句）时合并落盘，避免频繁写入 */
  function schedulePersistWords() {
    if (persistTimer !== undefined) window.clearTimeout(persistTimer)
    persistTimer = window.setTimeout(() => {
      persistTimer = undefined
      void persistWords()
    }, 400)
  }

  async function init() {
    try {
      const { id: sid, created } = await resolveSpaceId()
      spaceId.value = sid
      if (created) newSpaceId.value = sid
      await repo.flushPending(sid)
      await loadSpace(sid)
    } catch (e) {
      console.error('[VocabFlow] 初始化失败', e)
    } finally {
      ready.value = true
    }
  }

  async function loadSpace(sid: string) {
    dirty.clear()
    activeBookId.value = null
    words.value = []
    stats.value = {}
    wordsRevision++
    const [cachedBooks, l] = await Promise.all([db.getBooks(sid), db.getLogs()])
    if (spaceId.value !== sid) return
    books.value = cachedBooks
    logs.value = l
    await refreshStatsFromCache(sid)
    if (spaceId.value !== sid) return
    // 缓存优先渲染，云端数据在后台拉取完成后再刷新界面
    void refreshSpaceFromCloud(sid)
  }

  async function refreshStatsFromCache(sid: string) {
    const next: Record<string, BookStats> = {}
    for (const b of books.value) {
      const list = await db.getWords(sid, b.id)
      next[b.id] = computeStats(list)
      b.wordCount = list.length
    }
    if (spaceId.value !== sid) return
    stats.value = next
  }

  async function refreshSpaceFromCloud(sid: string) {
    try {
      const b = await repo.listBooks(sid)
      if (spaceId.value !== sid) return
      books.value = b
      loadedSpaceId.value = sid
      loadVersion.value++
      await refreshAllStats()
    } catch (e) {
      console.warn('[VocabFlow] 后台刷新空间数据失败', e)
    }
  }

  async function refreshBookStats(bookId: string) {
    const list = bookId === activeBookId.value ? words.value : await repo.listWords(spaceId.value, bookId)
    stats.value[bookId] = computeStats(list)
  }

  async function refreshAllStats() {
    const sid = spaceId.value
    if (!sid) return
    const all = await repo.listAllWords(sid)
    if (spaceId.value !== sid) return
    const byBook = new Map<string, WordItem[]>()
    for (const w of all) {
      const group = byBook.get(w.bookId)
      if (group) group.push(w)
      else byBook.set(w.bookId, [w])
    }
    const next: Record<string, BookStats> = {}
    for (const b of books.value) {
      const list = b.id === activeBookId.value ? words.value : (byBook.get(b.id) ?? [])
      next[b.id] = computeStats(list)
      b.wordCount = list.length
    }
    stats.value = next
    await db.setBooks(sid, books.value)
  }

  async function createBook(name: string): Promise<WordBook> {
    const book: WordBook = { id: uid(), name: name.trim(), createdAt: Date.now(), wordCount: 0 }
    books.value.push(book)
    stats.value[book.id] = { ...EMPTY_STATS }
    await db.setBooks(spaceId.value, books.value)
    await repo.saveBook(spaceId.value, book)
    return book
  }

  async function renameBook(bookId: string, name: string) {
    const book = books.value.find((b) => b.id === bookId)
    if (!book) return
    book.name = name.trim()
    await db.setBooks(spaceId.value, books.value)
    await repo.saveBook(spaceId.value, book)
  }

  async function deleteBook(bookId: string) {
    if (activeBookId.value === bookId) await closeBook()
    books.value = books.value.filter((b) => b.id !== bookId)
    delete stats.value[bookId]
    await db.setBooks(spaceId.value, books.value)
    await db.removeWords(spaceId.value, bookId)
    await repo.deleteBook(spaceId.value, bookId)
  }

  async function openBook(bookId: string) {
    await persistWords()
    const sid = spaceId.value
    activeBookId.value = bookId
    const rev = ++wordsRevision
    const cached = await db.getWords(sid, bookId)
    if (wordsRevision !== rev || activeBookId.value !== bookId || spaceId.value !== sid) return
    // 缓存优先：先用本机缓存立即渲染，云端拉取在后台完成后刷新
    words.value = cached
    stats.value[bookId] = computeStats(cached)
    await setBookWordCount(bookId, cached.length)
    void refreshActiveWords(sid, bookId)
  }

  async function refreshActiveWords(sid: string, bookId: string) {
    const rev = wordsRevision
    try {
      const list = await repo.listWords(sid, bookId)
      // 拉取期间用户改过词本或切换了词本/空间：丢弃这次结果
      if (spaceId.value !== sid || activeBookId.value !== bookId || wordsRevision !== rev) return
      // 列表查询不含例句，保留内存中已按需加载的例句
      const currentById = new Map(words.value.map((w) => [w.id, w]))
      let preservedExamples = false
      const next = list.map((w) => {
        const cur = currentById.get(w.id)
        if (!cur || w.example !== undefined) return w
        if (cur.example === undefined && cur.exampleTrans === undefined) return w
        preservedExamples = true
        return { ...w, example: cur.example, exampleTrans: cur.exampleTrans }
      })
      words.value = next
      if (preservedExamples) await db.setWords(sid, bookId, next)
      stats.value[bookId] = computeStats(next)
      await setBookWordCount(bookId, next.length)
    } catch (e) {
      console.warn('[VocabFlow] 后台刷新词本失败', e)
    }
  }

  /**
   * 按需加载例句（长字段）：不传 ids 时整本拉取，传入 ids 时只拉这些词。
   * 拉到后合并进当前词本并写入缓存；云端不可用时静默跳过。
   */
  async function loadExamples(bookId: string, ids?: string[]) {
    const sid = spaceId.value
    if (!sid) return
    const isActive = () => spaceId.value === sid && activeBookId.value === bookId
    const targets = ids
      ? [...new Set(ids)].filter((id) => !examplesLoaded.has(id) && !examplesLoading.has(id))
      : null
    if (targets && !targets.length) return
    const loadingKeys =
      targets ?? words.value.map((w) => w.id).filter((id) => !examplesLoaded.has(id) && !examplesLoading.has(id))
    if (!loadingKeys.length) return
    for (const id of loadingKeys) examplesLoading.add(id)
    try {
      const fetched = await repo.fetchWordExamples(sid, bookId, targets ?? undefined)
      if (!fetched || !isActive()) return
      let changed = false
      const merged = words.value.map((w) => {
        const patch = fetched[w.id]
        if (!patch || (w.example !== undefined && w.exampleTrans !== undefined)) return w
        changed = true
        return {
          ...w,
          example: w.example ?? patch.example,
          exampleTrans: w.exampleTrans ?? patch.exampleTrans,
        }
      })
      for (const id of loadingKeys) examplesLoaded.add(id)
      for (const id of Object.keys(fetched)) examplesLoaded.add(id)
      if (!changed) return
      words.value = merged
      await db.setWords(sid, bookId, merged)
    } finally {
      for (const id of loadingKeys) examplesLoading.delete(id)
    }
  }

  async function closeBook() {
    await persistWords()
    activeBookId.value = null
    words.value = []
    wordsRevision++
  }

  async function setBookWordCount(bookId: string, count: number) {
    const book = books.value.find((b) => b.id === bookId)
    if (!book || book.wordCount === count) return
    book.wordCount = count
    await db.setBooks(spaceId.value, books.value)
  }

  /** 批量添加单词，自动跳过同词本内重复词（忽略大小写），返回实际新增的条目 */
  async function addWords(bookId: string, inputs: NewWordInput[]): Promise<WordItem[]> {
    const isActive = bookId === activeBookId.value
    const current = isActive ? words.value : await repo.listWords(spaceId.value, bookId)
    const existing = new Set(current.map((w) => w.word.trim().toLowerCase()))
    const now = Date.now()
    const fresh: WordItem[] = []

    for (const inp of inputs) {
      const text = inp.word.trim()
      if (!text) continue
      const key = text.toLowerCase()
      if (existing.has(key)) continue
      existing.add(key)
      fresh.push(newWord(bookId, { ...inp, word: text, meaning: inp.meaning.trim() }, uid(), now))
    }
    if (!fresh.length) return []

    const merged = [...current, ...fresh]
    if (isActive) {
      wordsRevision++
      words.value = merged
    }
    await db.setWords(spaceId.value, bookId, merged)
    stats.value[bookId] = computeStats(merged)
    await setBookWordCount(bookId, merged.length)
    // 只上传新增的词，超过 500 条由存储层自动分批
    await repo.saveWords(spaceId.value, fresh)
    return fresh
  }

  function updateWord(id: string, patch: Partial<WordItem>, persist = true) {
    const idx = words.value.findIndex((w) => w.id === id)
    if (idx < 0) return
    const prev = words.value[idx]
    const next = { ...prev, ...patch }
    wordsRevision++
    words.value[idx] = next
    markDirty(id)
    if (persist) void persistWords()
    else schedulePersistWords()
    if (prev.status !== next.status && activeBookId.value) {
      stats.value[activeBookId.value] = computeStats(words.value)
    }
  }

  async function deleteWord(id: string) {
    const before = words.value.length
    words.value = words.value.filter((w) => w.id !== id)
    if (words.value.length === before) return
    wordsRevision++
    dirty.delete(id)
    if (activeBookId.value) {
      stats.value[activeBookId.value] = computeStats(words.value)
      await db.setWords(spaceId.value, activeBookId.value, words.value)
      await setBookWordCount(activeBookId.value, words.value.length)
    }
    await repo.deleteWord(spaceId.value, id)
  }

  /** 提交一次复习评分：先同步更新本地状态（零延迟），再异步 upsert 到云端 */
  function applyReview(wordId: string, grade: Grade): WordItem | null {
    const idx = words.value.findIndex((w) => w.id === wordId)
    if (idx < 0) return null
    const prev = words.value[idx]
    const updated = schedule(prev, grade)
    wordsRevision++
    words.value[idx] = updated
    markDirty(updated.id)
    void persistWords()

    const key = dayKey()
    const log = { ...(logs.value[key] ?? EMPTY_LOG) }
    log.reviewed += 1
    if (grade !== 'again') log.correct += 1
    if (prev.status === 'new') log.newLearned += 1
    logs.value = { ...logs.value, [key]: log }
    void db.setLogs(logs.value)

    if (activeBookId.value) stats.value[activeBookId.value] = computeStats(words.value)
    return updated
  }

  /** 切换同步空间：先落盘当前词本，再加载目标空间的数据 */
  async function switchSpace(rawId: string): Promise<boolean> {
    const id = normalizeSpaceId(rawId)
    if (!isValidSpaceId(id)) return false
    if (id === spaceId.value) return true
    await closeBook()
    spaceId.value = id
    newSpaceId.value = ''
    loadedSpaceId.value = ''
    persistSpaceId(id)
    await repo.flushPending(id)
    await loadSpace(id)
    return true
  }

  /**
   * 把当前空间的词本与单词（含学习进度）复制到目标空间：本机缓存与云端各写一份。
   * 云端写入走 repo，自动携带目标空间的 x-space-id 请求头；离线时进入目标空间待同步队列。
   */
  async function copySpaceData(toId: string): Promise<{ books: number; words: number }> {
    const fromId = spaceId.value
    await persistWords()
    // 走 repo 读取（带当前空间 x-space-id 请求头）：云端优先，离线或本地模式回退本机缓存
    const srcBooks = await repo.listBooks(fromId)
    const srcWords = await repo.listAllWords(fromId, { full: true })
    const newBooks: WordBook[] = []
    const wordsByBook = new Map<string, WordItem[]>()
    const idMap = new Map<string, string>()
    for (const b of srcBooks) {
      const nid = uid()
      idMap.set(b.id, nid)
      wordsByBook.set(nid, [])
      newBooks.push({ id: nid, name: b.name, createdAt: b.createdAt, wordCount: 0 })
    }
    let wordCount = 0
    for (const w of srcWords) {
      const nid = idMap.get(w.bookId)
      if (!nid) continue
      wordsByBook.get(nid)!.push({ ...w, id: uid(), bookId: nid })
      wordCount++
    }
    for (const b of newBooks) b.wordCount = wordsByBook.get(b.id)!.length
    await db.setBooks(toId, newBooks)
    for (const b of newBooks) {
      await db.setWords(toId, b.id, wordsByBook.get(b.id)!)
      await repo.saveBook(toId, b)
    }
    await repo.saveWords(
      toId,
      newBooks.flatMap((b) => wordsByBook.get(b.id)!),
    )
    return { books: newBooks.length, words: wordCount }
  }

  /** 生成并切换到一个全新的空间码，并把当前空间的词本与单词复制过去（原空间数据仍保留） */
  async function resetSpace(): Promise<{ id: string; books: number; words: number }> {
    let id = generateSpaceId()
    while (id === spaceId.value) id = generateSpaceId()
    const copied = await copySpaceData(id)
    await switchSpace(id)
    newSpaceId.value = id
    return { id, ...copied }
  }

  /** 网络恢复或手动重试：重放所有空间的离线队列，并重新拉取当前空间数据 */
  async function retrySync() {
    const sid = spaceId.value
    if (!sid) return
    const spaces = new Set(await db.pendingSpaceIds())
    spaces.add(sid)
    let ok = true
    for (const s of spaces) {
      const res = await repo.flushPending(s, { includeDead: s === sid })
      if (s === sid) ok = res
    }
    if (ok && !activeBookId.value) await loadSpace(sid)
  }

  async function exportData(): Promise<BackupFile> {
    const sid = spaceId.value
    await persistWords()
    // 始终走云端全量（先重放队列）；离线时 listAllWords 内部回退到本地缓存
    const all = await repo.listAllWords(sid, { full: true })
    const wordsByBook: Record<string, WordItem[]> = {}
    for (const b of books.value) wordsByBook[b.id] = []
    for (const w of all) (wordsByBook[w.bookId] ??= []).push({ ...w })
    return createBackup(sid, books.value, wordsByBook, logs.value)
  }

  /** 导入 JSON 备份：按 id 合并到当前空间（不改已有词本名，已存在的单词跳过以保留学习进度） */
  async function importData(data: BackupFile): Promise<{ books: number; words: number; skipped: number }> {
    const sid = spaceId.value
    if (!sid) return { books: 0, words: 0, skipped: 0 }
    await persistWords()
    let wordCount = 0
    let skipped = 0
    let bookCount = 0
    const byId = new Map(books.value.map((b) => [b.id, b]))

    async function ensureBook(id: string, name: string, createdAt?: number): Promise<WordBook> {
      const existing = byId.get(id)
      if (existing) return existing
      const book: WordBook = { id, name: name || '导入的词本', createdAt: createdAt ?? Date.now(), wordCount: 0 }
      books.value.push(book)
      byId.set(id, book)
      bookCount++
      await repo.saveBook(sid, book)
      return book
    }

    for (const b of data.books) await ensureBook(b.id, b.name, b.createdAt)

    for (const [bookId, list] of Object.entries(data.words)) {
      if (!list.length) continue
      // 传空名称：仅在该词本不存在时以默认名新建，不覆盖 books 里的真实名称
      await ensureBook(bookId, '')
      const cached = await db.getWords(sid, bookId)
      const existingIds = new Set(cached.map((w) => w.id))
      const fresh: WordItem[] = []
      for (const raw of list) {
        const w = { ...raw, bookId }
        if (existingIds.has(w.id)) {
          skipped++
          continue
        }
        existingIds.add(w.id)
        fresh.push(w)
      }
      if (!fresh.length) continue
      await db.setWords(sid, bookId, [...cached, ...fresh])
      await repo.saveWords(sid, fresh)
      wordCount += fresh.length
    }

    const mergedLogs: Record<string, DayLog> = { ...logs.value }
    for (const [key, v] of Object.entries(data.logs)) {
      const cur = mergedLogs[key]
      mergedLogs[key] = cur
        ? {
            reviewed: Math.max(cur.reviewed, v.reviewed),
            correct: Math.max(cur.correct, v.correct),
            newLearned: Math.max(cur.newLearned, v.newLearned),
          }
        : { ...v }
    }
    logs.value = mergedLogs
    await db.setLogs(mergedLogs)
    await db.setBooks(sid, books.value)

    const active = activeBookId.value
    await loadSpace(sid)
    if (active && books.value.some((b) => b.id === active)) await openBook(active)
    return { books: bookCount, words: wordCount, skipped }
  }

  return {
    spaceId,
    books,
    activeBookId,
    words,
    logs,
    stats,
    ready,
    loadVersion,
    loadedSpaceId,
    newSpaceId,
    activeBook,
    activeStats,
    todayLog,
    totalStats,
    init,
    refreshBookStats,
    refreshAllStats,
    createBook,
    renameBook,
    deleteBook,
    openBook,
    closeBook,
    loadExamples,
    addWords,
    updateWord,
    deleteWord,
    applyReview,
    persistWords,
    schedulePersistWords,
    switchSpace,
    resetSpace,
    retrySync,
    exportData,
    importData,
  }
})
