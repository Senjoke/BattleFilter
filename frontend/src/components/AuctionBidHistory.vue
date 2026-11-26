<script setup lang="ts">
import { History, Undo2 } from 'lucide-vue-next'
defineProps<{ state: any; viewer: 'admin' | 'captain'; interactive: boolean }>()
defineEmits<{ (event: 'undoTo', bidId: number): void }>()
const time = (value: string) => new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit'
}).format(new Date(value))
</script>

<template>
  <section class="border-t border-gray-200 pt-5" aria-label="当前选手竞价历史">
    <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
      <h3 class="inline-flex items-center gap-2 text-base font-semibold text-gray-800"><History class="w-4 h-4" />竞价历史</h3>
      <span class="text-xs text-gray-500">北京时间 · {{ state?.bidHistory?.length || 0 }} 条</span>
    </div>
    <ol v-if="state?.bidHistory?.length" class="max-h-72 overflow-y-auto divide-y divide-gray-100">
      <li v-for="bid in state.bidHistory" :key="bid.id" class="grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 gap-y-1 py-3" :class="bid.voided ? 'text-gray-400' : 'text-gray-800'">
        <div class="min-w-0 flex flex-wrap items-center gap-2">
          <span class="break-all" :class="{ 'line-through': bid.voided }">{{ bid.teamName }} · {{ bid.amount }} 点</span>
          <span v-if="bid.voided" class="text-xs">已撤销</span>
          <span v-else-if="bid.id === state.currentHighestBidId" class="text-xs text-emerald-700">当前最高价</span>
        </div>
        <time :datetime="bid.createdAt" class="text-xs tabular-nums">{{ time(bid.createdAt) }}</time>
        <button v-if="viewer === 'admin'" @click="$emit('undoTo', bid.id)"
          :disabled="!interactive || !state.biddingLocked || bid.voided || bid.id === state.currentHighestBidId"
          title="保留此报价，撤销它之后的有效报价"
          class="col-span-2 sm:col-span-1 justify-self-end inline-flex items-center gap-1 text-xs text-blue-700 disabled:text-gray-400 disabled:cursor-not-allowed py-1">
          <Undo2 class="w-3.5 h-3.5" />撤销到此价
        </button>
      </li>
    </ol>
    <p v-else class="py-4 text-sm text-gray-400">{{ state?.currentPlayer ? '本轮暂无报价' : '暂无正在竞拍的选手' }}</p>
  </section>
</template>
