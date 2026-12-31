<script setup lang="ts">
import { Moon, Sun } from 'lucide-vue-next'
import { useSettingsStore } from '../stores/settings'

const settings = useSettingsStore()
</script>

<template>
  <button
    class="icon-btn"
    :title="settings.theme === 'dark' ? '切换到浅色模式' : '切换到暗黑模式'"
    @click="settings.toggleTheme()"
  >
    <Sun v-if="settings.theme === 'dark'" :size="18" />
    <Moon v-else :size="18" />
  </button>
</template>
