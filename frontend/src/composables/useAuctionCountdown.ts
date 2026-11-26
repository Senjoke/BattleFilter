import { computed, onBeforeUnmount, ref, watch } from 'vue'

export function useAuctionCountdown(getState: () => any) {
  const elapsed = ref(0)
  let receivedAt = performance.now()
  let serverTime = Date.now()
  watch(() => getState()?.serverTime, (value) => {
    const time = Date.parse(value)
    serverTime = Number.isFinite(time) ? time : Date.now()
    receivedAt = performance.now()
    elapsed.value = 0
  }, { immediate: true })
  const interval = window.setInterval(() => { elapsed.value = performance.now() - receivedAt }, 200)
  onBeforeUnmount(() => window.clearInterval(interval))
  const seconds = computed(() => {
    const countdown = getState()?.countdown
    if (!countdown) return null
    if (countdown.expired) return 0
    return Math.max(0, Math.ceil((Date.parse(countdown.endsAt) - serverTime - elapsed.value) / 1000))
  })
  const expired = computed(() => seconds.value === 0)
  const label = computed(() => {
    if (seconds.value === null) return ''
    return `${String(Math.floor(seconds.value / 60)).padStart(2, '0')}:${String(seconds.value % 60).padStart(2, '0')}`
  })
  return { label, expired }
}
