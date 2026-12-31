<script setup lang="ts">
import type { WordStatus } from '../types'

defineProps<{ status: WordStatus }>()

const labels: Record<WordStatus, string> = { new: '新词', learning: '学习中', mastered: '已掌握' }
</script>

<template>
  <span
    class="chip"
    :class="{
      'chip-accent': status === 'new',
      'chip-warn': status === 'learning',
      'chip-good': status === 'mastered',
    }"
  >
    {{ labels[status] }}
  </span>
</template>
