import { defineStore } from 'pinia'
import { ref } from 'vue'
import { getRepoStatus, onRepoStatus, type RepoStatus } from '../lib/repo'
import { cloudConfigError, isCloudEnabled } from '../lib/supabase'

export const useSyncStore = defineStore('sync', () => {
  const status = ref<RepoStatus>(getRepoStatus())
  const cloudEnabled = isCloudEnabled
  const configError = cloudConfigError
  let started = false

  function start() {
    if (started) return
    started = true
    onRepoStatus((s) => {
      status.value = s
    })
    status.value = getRepoStatus()
  }

  return { status, cloudEnabled, configError, start }
})
