import { db, type DictResult } from './db'

const API = 'https://api.dictionaryapi.dev/api/v2/entries/en/'
/** 同源代理路径：开发环境由 Vite 转发，生产环境若部署了反向代理也可复用 */
const PROXY_PATH = '/dict-api/'

interface ApiPhonetic {
  text?: string
}
interface ApiDefinition {
  definition?: string
  example?: string
}
interface ApiMeaning {
  partOfSpeech?: string
  definitions?: ApiDefinition[]
}
interface ApiEntry {
  phonetic?: string
  phonetics?: ApiPhonetic[]
  meanings?: ApiMeaning[]
}

type FetchResult = { ok: true; data: unknown } | { ok: false; notFound: boolean }

async function fetchEntries(url: string): Promise<FetchResult> {
  try {
    // 词典 API 偶发慢响应，超时即视为本次未命中，不阻塞批量导入
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
    if (res.status === 404) return { ok: false, notFound: true }
    if (!res.ok) return { ok: false, notFound: false }
    return { ok: true, data: await res.json() }
  } catch {
    return { ok: false, notFound: false }
  }
}

function parseEntries(data: ApiEntry[]): DictResult {
  let phonetic: string | undefined
  let example: string | undefined

  for (const entry of data) {
    if (!phonetic) {
      phonetic = entry.phonetic || entry.phonetics?.find((p) => p.text)?.text
    }
    if (!example) {
      for (const meaning of entry.meanings ?? []) {
        const def = meaning.definitions?.find((d) => d.example)
        if (def?.example) {
          example = def.example
          break
        }
      }
    }
    if (phonetic && example) break
  }

  return { phonetic, example }
}

/** 查询 Free Dictionary API，结果缓存在 IndexedDB；未收录时缓存空对象避免重复请求 */
export async function fetchDictionary(rawWord: string): Promise<DictResult | null> {
  const word = rawWord.trim().toLowerCase()
  if (!word || !/^[a-z][a-z' -]*$/.test(word)) return null

  const cached = await db.getDict(word)
  if (cached) return cached.phonetic || cached.example ? cached : null

  const encoded = encodeURIComponent(word)
  let result: FetchResult
  if (import.meta.env.DEV) {
    result = await fetchEntries(PROXY_PATH + encoded)
  } else {
    result = await fetchEntries(API + encoded)
    if (!result.ok && !result.notFound) result = await fetchEntries(PROXY_PATH + encoded)
  }

  if (!result.ok) {
    if (result.notFound) await db.setDict(word, {})
    return null
  }
  if (!Array.isArray(result.data) || result.data.length === 0) return null

  const parsed = parseEntries(result.data as ApiEntry[])
  await db.setDict(word, parsed)
  return parsed.phonetic || parsed.example ? parsed : null
}
