import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const url = (import.meta.env.VITE_SUPABASE_URL ?? '').trim()
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim()

export const SUPABASE_MISSING_MESSAGE =
  '未配置 Supabase 环境变量（VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY），当前为本地模式，数据仅保存在本机浏览器。'

function initClient(): { client: SupabaseClient | null; error: string | null } {
  if (!url || !anonKey) return { client: null, error: SUPABASE_MISSING_MESSAGE }
  if (!/^https?:\/\//i.test(url)) {
    return {
      client: null,
      error: `VITE_SUPABASE_URL 格式不正确（应以 https:// 开头）：${url}`,
    }
  }
  try {
    return { client: createClient(url, anonKey), error: null }
  } catch (e) {
    return { client: null, error: `Supabase 客户端初始化失败：${e instanceof Error ? e.message : String(e)}` }
  }
}

const initialized = initClient()

/** 未配置环境变量时为 null，所有云操作会自动降级为本地存储 */
export const supabase: SupabaseClient | null = initialized.client
export const isCloudEnabled = !!supabase

const spaceClients = new Map<string, SupabaseClient>()

/**
 * 按空间创建的客户端：每个请求附带 x-space-id 请求头，
 * 供 Supabase RLS 策略校验 space_id（见 supabase/rls.sql）。
 */
export function getSpaceClient(spaceId: string): SupabaseClient | null {
  if (!initialized.client) return null
  let client = spaceClients.get(spaceId)
  if (!client) {
    client = createClient(url, anonKey, { global: { headers: { 'x-space-id': spaceId } } })
    spaceClients.set(spaceId, client)
  }
  return client
}
/** 降级原因；云端可用时为 null */
export const cloudConfigError: string | null = initialized.error

if (cloudConfigError) {
  console.warn('[VocabFlow]', cloudConfigError)
}
