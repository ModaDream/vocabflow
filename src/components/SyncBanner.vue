<script setup lang="ts">
import { CloudOff, RefreshCw } from 'lucide-vue-next'
import { computed } from 'vue'
import { useSyncStore } from '../stores/sync'
import { useVocabStore } from '../stores/vocab'

const sync = useSyncStore()
const vocab = useVocabStore()

const localMode = computed(() => !sync.cloudEnabled)
const error = computed(() => sync.status.lastError)
const pending = computed(() => sync.status.pending)
const deadLetters = computed(() => sync.status.deadLetters)
const visible = computed(() => localMode.value || !!error.value || pending.value > 0 || deadLetters.value > 0)
</script>

<template>
  <div
    v-if="visible"
    class="border-b px-4 py-2 text-xs"
    :class="localMode ? 'border-warn/20 bg-warn-soft text-warn' : 'border-bad/20 bg-bad-soft text-bad'"
  >
    <div class="mx-auto flex max-w-4xl flex-wrap items-center gap-x-2 gap-y-1">
      <CloudOff :size="14" class="shrink-0" />
      <span v-if="localMode" class="min-w-0 flex-1 leading-relaxed">
        本地模式：未配置 Supabase 环境变量（VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY），数据仅保存在本机浏览器。
      </span>
      <template v-else>
        <span class="min-w-0 flex-1 leading-relaxed">
          <template v-if="error">
            {{ sync.status.online ? '' : '云端同步失败：' }}{{ error }}。<template v-if="pending">已使用本地缓存，{{ pending }} 条更改待同步。</template>
          </template>
          <template v-else-if="pending">{{ pending }} 条更改尚未同步到云端，当前数据已保存在本机缓存。</template>
          <template v-else>有 {{ deadLetters }} 条更改因数据错误已跳过，可在「同步空间」中重试。</template>
        </span>
        <button
          class="btn btn-soft shrink-0 px-2.5 py-1 text-xs"
          :disabled="sync.status.syncing"
          @click="vocab.retrySync()"
        >
          <RefreshCw :size="12" :class="sync.status.syncing ? 'animate-spin' : ''" /> 重试
        </button>
      </template>
    </div>
  </div>
</template>
