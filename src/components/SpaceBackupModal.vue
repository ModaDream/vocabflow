<script setup lang="ts">
import { Check, Copy, ShieldAlert } from 'lucide-vue-next'
import { computed, onUnmounted, ref } from 'vue'
import { buildShareUrl } from '../lib/space'
import { copyText } from '../lib/utils'
import { useUiStore } from '../stores/ui'
import Modal from './Modal.vue'

const props = defineProps<{ spaceId: string; fresh?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const ui = useUiStore()

const shareUrl = computed(() => buildShareUrl(props.spaceId))
const copiedCode = ref(false)
const copiedLink = ref(false)
let codeTimer: number | undefined
let linkTimer: number | undefined

async function copyCode() {
  if (!(await copyText(props.spaceId))) {
    ui.notify('复制失败，请手动选择空间码复制')
    return
  }
  copiedCode.value = true
  ui.notify('已复制空间码，请妥善保存')
  window.clearTimeout(codeTimer)
  codeTimer = window.setTimeout(() => {
    copiedCode.value = false
  }, 1600)
}

async function copyLink() {
  if (!(await copyText(shareUrl.value))) {
    ui.notify('复制失败，请手动复制链接')
    return
  }
  copiedLink.value = true
  ui.notify('已复制分享链接')
  window.clearTimeout(linkTimer)
  linkTimer = window.setTimeout(() => {
    copiedLink.value = false
  }, 1600)
}

onUnmounted(() => {
  window.clearTimeout(codeTimer)
  window.clearTimeout(linkTimer)
})
</script>

<template>
  <Modal title="请保存你的空间码" @close="emit('close')">
    <div class="flex items-start gap-3 rounded-xl border border-warn/25 bg-warn-soft px-3.5 py-3 text-sm text-warn">
      <ShieldAlert :size="18" class="mt-0.5 shrink-0" />
      <p class="leading-relaxed">
        <template v-if="fresh">这是为你新生成的空间码。</template>
        空间码是找回词库的唯一凭证，换设备或清除浏览器数据后需要靠它恢复，丢失后数据无法找回。
      </p>
    </div>

    <div class="mt-4">
      <p class="text-sm font-medium">当前空间码</p>
      <code
        class="mt-2 block rounded-xl border border-line bg-bg px-3.5 py-2.5 font-mono text-base font-semibold tracking-wider break-all select-all"
      >
        {{ spaceId }}
      </code>
      <div class="mt-2.5 flex flex-wrap gap-2">
        <button class="btn btn-primary" @click="copyCode">
          <component :is="copiedCode ? Check : Copy" :size="15" /> {{ copiedCode ? '已复制空间码' : '复制空间码' }}
        </button>
        <button class="btn btn-soft" @click="copyLink">
          <component :is="copiedLink ? Check : Copy" :size="15" /> {{ copiedLink ? '已复制链接' : '复制链接' }}
        </button>
      </div>
    </div>

    <p class="mt-3 text-xs leading-relaxed text-muted">
      本机会记住最近用过的空间，方便随时切回；但清除浏览器数据后记录也会消失，请把空间码复制保存到安全的地方（如备忘录或密码管理器）。
    </p>

    <div class="mt-5 flex justify-end">
      <button class="btn btn-soft px-5" @click="emit('close')">我已保存</button>
    </div>
  </Modal>
</template>
