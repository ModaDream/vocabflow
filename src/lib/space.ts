import { db } from './db'

export const SPACE_STORAGE_KEY = 'vocabflow_space_id'
export const SPACE_QUERY_KEY = 'space'

// 去掉易混淆的 0/1/l/o/i，便于口头或手抄传递
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz'
const SPACE_LEN = 16
const SPACE_RE = /^[a-z0-9_-]{4,64}$/

export function normalizeSpaceId(raw: string): string {
  return raw.trim().toLowerCase()
}

export function isValidSpaceId(id: string): boolean {
  return SPACE_RE.test(id)
}

export function generateSpaceId(): string {
  const bytes = new Uint8Array(SPACE_LEN)
  crypto.getRandomValues(bytes)
  let out = ''
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length]
  return out
}

function readUrlSpace(): string | null {
  const raw = new URLSearchParams(window.location.search).get(SPACE_QUERY_KEY)
  const id = raw ? normalizeSpaceId(raw) : ''
  return id && isValidSpaceId(id) ? id : null
}

function readStoredSpace(): string | null {
  try {
    const id = normalizeSpaceId(localStorage.getItem(SPACE_STORAGE_KEY) ?? '')
    return id && isValidSpaceId(id) ? id : null
  } catch {
    return null
  }
}

/** 把空间码写入 localStorage 并同步到地址栏 ?space= */
export function persistSpaceId(spaceId: string) {
  try {
    localStorage.setItem(SPACE_STORAGE_KEY, spaceId)
  } catch {
    // 隐私模式等场景下 localStorage 不可用，仅依赖 URL 传递
  }
  try {
    const url = new URL(window.location.href)
    url.searchParams.set(SPACE_QUERY_KEY, spaceId)
    window.history.replaceState(null, '', url.toString())
  } catch {
    // 忽略地址栏更新失败
  }
}

/** 解析当前空间码：URL ?space= > localStorage > 新生成 16 位随机码 */
export async function resolveSpaceId(): Promise<string> {
  const fromUrl = readUrlSpace()
  if (fromUrl) {
    persistSpaceId(fromUrl)
    return fromUrl
  }
  const stored = readStoredSpace()
  if (stored) {
    persistSpaceId(stored)
    return stored
  }
  const fresh = generateSpaceId()
  try {
    await db.migrateLegacy(fresh)
  } catch {
    // 旧数据迁移失败不影响新空间使用
  }
  persistSpaceId(fresh)
  return fresh
}

/** 生成可直接分享给其他设备的链接（保留当前路径，仅带 ?space=） */
export function buildShareUrl(spaceId: string): string {
  const url = new URL(window.location.href)
  url.searchParams.set(SPACE_QUERY_KEY, spaceId)
  url.hash = ''
  return url.toString()
}
