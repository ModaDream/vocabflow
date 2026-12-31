import localforage from 'localforage'
import type { DayLog, WordBook, WordItem } from '../types'

export interface DictResult {
  phonetic?: string
  example?: string
}

export interface SpaceMeta {
  /** 该空间是否已与云端完成过首次同步（此后以云端数据为准，避免误把缓存回传） */
  synced: boolean
}

const store = localforage.createInstance({
  name: 'vocabflow',
  storeName: 'vocabflow',
  description: 'VocabFlow 词库与学习记录（本地缓存）',
})

const K = {
  books: (spaceId: string) => `books:${spaceId}`,
  words: (spaceId: string, bookId: string) => `words:${spaceId}:${bookId}`,
  meta: (spaceId: string) => `meta:${spaceId}`,
  pending: (spaceId: string) => `pending:${spaceId}`,
  dead: (spaceId: string) => `dead:${spaceId}`,
  logs: 'logs',
  dict: (word: string) => `dict:${word}`,
  // 旧版本（无空间码）使用的键
  legacyBooks: 'books',
  legacyWords: (bookId: string) => `words:${bookId}`,
}

// Vue 响应式 Proxy 无法被 IndexedDB 的结构化克隆序列化，写入前转成纯对象
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export const db = {
  getBooks(spaceId: string): Promise<WordBook[]> {
    return store.getItem<WordBook[]>(K.books(spaceId)).then((v) => v ?? [])
  },
  setBooks(spaceId: string, books: WordBook[]): Promise<WordBook[]> {
    return store.setItem(K.books(spaceId), plain(books))
  },

  getWords(spaceId: string, bookId: string): Promise<WordItem[]> {
    return store.getItem<WordItem[]>(K.words(spaceId, bookId)).then((v) => v ?? [])
  },
  setWords(spaceId: string, bookId: string, words: WordItem[]): Promise<WordItem[]> {
    return store.setItem(K.words(spaceId, bookId), plain(words))
  },
  removeWords(spaceId: string, bookId: string): Promise<void> {
    return store.removeItem(K.words(spaceId, bookId))
  },

  getMeta(spaceId: string): Promise<SpaceMeta> {
    return store.getItem<SpaceMeta>(K.meta(spaceId)).then((v) => v ?? { synced: false })
  },
  setMeta(spaceId: string, meta: SpaceMeta): Promise<SpaceMeta> {
    return store.setItem(K.meta(spaceId), meta)
  },

  getPending<T>(spaceId: string): Promise<T[]> {
    return store.getItem<T[]>(K.pending(spaceId)).then((v) => v ?? [])
  },
  setPending<T>(spaceId: string, ops: T[]): Promise<T[]> {
    return store.setItem(K.pending(spaceId), plain(ops))
  },
  /** 所有仍有待同步操作的空间 id（用于网络恢复时逐个重放） */
  async pendingSpaceIds(): Promise<string[]> {
    const keys = await store.keys()
    return keys.filter((k) => k.startsWith('pending:')).map((k) => k.slice('pending:'.length))
  },

  getDead<T>(spaceId: string): Promise<T[]> {
    return store.getItem<T[]>(K.dead(spaceId)).then((v) => v ?? [])
  },
  setDead<T>(spaceId: string, ops: T[]): Promise<T[]> {
    return store.setItem(K.dead(spaceId), plain(ops))
  },

  /** 把旧版本（无空间码）的本地词库迁移到新空间，成功迁移返回 true */
  async migrateLegacy(spaceId: string): Promise<boolean> {
    const legacyBooks = await store.getItem<WordBook[]>(K.legacyBooks)
    if (!legacyBooks?.length) return false
    for (const b of legacyBooks) {
      const words = await store.getItem<WordItem[]>(K.legacyWords(b.id))
      if (words?.length) await store.setItem(K.words(spaceId, b.id), words)
      await store.removeItem(K.legacyWords(b.id))
    }
    await store.setItem(K.books(spaceId), legacyBooks)
    await store.removeItem(K.legacyBooks)
    return true
  },

  getLogs(): Promise<Record<string, DayLog>> {
    return store.getItem<Record<string, DayLog>>(K.logs).then((v) => v ?? {})
  },
  setLogs(logs: Record<string, DayLog>): Promise<Record<string, DayLog>> {
    return store.setItem(K.logs, plain(logs))
  },

  getDict(word: string): Promise<DictResult | null> {
    return store.getItem<DictResult>(K.dict(word))
  },
  setDict(word: string, value: DictResult): Promise<DictResult> {
    return store.setItem(K.dict(word), value)
  },
}
