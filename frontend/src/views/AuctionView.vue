<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { LogOut, RefreshCcw } from 'lucide-vue-next'
import { useAuctionSocket } from '../composables/useAuctionSocket'
import AuctionBoard from '../components/AuctionBoard.vue'

const router = useRouter()
const auctionState = ref<any>(null)
const myTeamId = ref<number | null>(null)
const bidAmount = ref<number | null>(1)
const isLoading = ref(false)
const currentRoundId = ref<string | null>(null)
const isBidEditing = ref(false)

const syncBidAmount = (force = false) => {
  const player = auctionState.value?.currentPlayer
  const nextRoundId = auctionState.value?.currentRoundId ?? null
  const playerChanged = nextRoundId !== currentRoundId.value
  currentRoundId.value = nextRoundId

  if (!player) {
    bidAmount.value = 1
    isBidEditing.value = false
    return
  }

  const minBid = Number(auctionState.value.currentHighestBid || 0) + 1
  const myTeam = auctionState.value.teams?.find((team: any) => team.id === myTeamId.value)
  const maxBid = Number(myTeam?.budgetRemaining || 0)
  const bid = Number(bidAmount.value)

  if (playerChanged) {
    bidAmount.value = minBid
    isBidEditing.value = false
    return
  }

  if (isBidEditing.value && !force) return

  if (maxBid < minBid) {
    bidAmount.value = minBid
    return
  }

  if (!Number.isInteger(bid) || bid <= Number(auctionState.value.currentHighestBid || 0)) {
    bidAmount.value = minBid
    return
  }

  if (bid > maxBid) {
    bidAmount.value = minBid
    return
  }

  bidAmount.value = bid
}

const getBidBounds = () => {
  const currentHighestBid = Number(auctionState.value?.currentHighestBid || 0)
  const myTeam = auctionState.value?.teams?.find((team: any) => team.id === myTeamId.value)
  return {
    currentHighestBid,
    minimumBid: currentHighestBid + 1,
    maxBid: Number(myTeam?.budgetRemaining || 0),
    hasCurrentPlayer: Boolean(auctionState.value?.currentPlayer),
    hasTeam: Boolean(myTeam)
  }
}

const auctionSocket = useAuctionSocket({
  role: 'captain',
  onState: state => {
    auctionState.value = state
    myTeamId.value = state.myTeamId
    syncBidAmount()
    isLoading.value = false
  },
  onUnauthorized: () => {
    localStorage.removeItem('auctionCaptainToken')
    router.push('/auction-login')
  }
})
const canOperate = auctionSocket.canOperate
const connected = auctionSocket.connected
const connectionNotice = auctionSocket.notice
const fetchAuctionState = () => auctionSocket.sync()

const increaseBid = () => {
  isBidEditing.value = false
  const { minimumBid, maxBid } = getBidBounds()
  if (maxBid < minimumBid) {
    bidAmount.value = minimumBid
    return
  }
  const current = Number.isFinite(Number(bidAmount.value)) ? Math.floor(Number(bidAmount.value)) : minimumBid - 1
  bidAmount.value = Math.min(Math.max(current + 1, minimumBid), maxBid)
}

const decreaseBid = () => {
  isBidEditing.value = false
  const { minimumBid, maxBid } = getBidBounds()
  if (maxBid < minimumBid) {
    bidAmount.value = minimumBid
    return
  }
  const current = Number.isFinite(Number(bidAmount.value)) ? Math.floor(Number(bidAmount.value)) : minimumBid
  bidAmount.value = Math.min(Math.max(current - 1, minimumBid), maxBid)
}

const updateBidAmount = (value: string) => {
  bidAmount.value = value.trim() === '' ? null : Number(value)
}

const startBidEdit = () => {
  isBidEditing.value = true
}

const finishBidEdit = () => {
  isBidEditing.value = false
  syncBidAmount(true)
}

const validateBidAmount = () => {
  const { currentHighestBid, minimumBid, maxBid, hasCurrentPlayer, hasTeam } = getBidBounds()
  const bid = Number(bidAmount.value)

  if (!hasCurrentPlayer) return '当前没有正在拍卖的队员'
  if (!canOperate.value) return '请等待连接恢复或上次出价确认'
  if (auctionState.value?.biddingLocked) return '管理员已锁定竞价'
  if (!hasTeam) return '未找到本队信息'
  if (bidAmount.value === null) return '请输入出价'
  if (!Number.isInteger(bid)) return '出价必须是整数'
  if (bid <= currentHighestBid) return `出价必须大于当前竞价 ${currentHighestBid}，最低出价为 ${minimumBid}`
  if (bid > maxBid) return `出价不能超过本队剩余资金 ${maxBid}`
  return ''
}

const submitBid = async () => {
  const validationError = validateBidAmount()
  if (validationError) {
    alert(validationError)
    syncBidAmount(true)
    return
  }

  try {
    const command = auctionSocket.prepare('bid', { bidAmount: Number(bidAmount.value) })
    const res = await auctionSocket.execute(command)
    if (!res.success) {
      alert(res.message || '出价失败')
    }
  } catch (error: any) {
    alert(error.message || '出价结果待确认，请等待重新同步')
  }
}

const logout = () => {
  localStorage.removeItem('auctionCaptainToken')
  router.push('/auction-login')
}

onMounted(() => {
  isLoading.value = true
  auctionSocket.start()
})

onBeforeUnmount(() => {
  auctionSocket.stop()
})
</script>

<template>
  <div class="min-h-screen bg-gray-100">
    <header class="bg-gray-900 text-white">
      <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
        <div>
          <h1 class="text-lg font-bold">拍卖分队</h1>
          <p class="text-xs text-gray-400">队长竞价面板</p>
        </div>
        <div class="flex items-center gap-2">
          <button @click="fetchAuctionState" class="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-sm text-gray-300 hover:bg-gray-800 hover:text-white">
            <RefreshCcw class="w-4 h-4" />
            刷新
          </button>
          <button @click="logout" class="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-sm text-red-300 hover:bg-gray-800 hover:text-red-200">
            <LogOut class="w-4 h-4" />
            退出
          </button>
        </div>
      </div>
    </header>

    <main class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
      <p role="status" class="mb-4 text-sm" :class="connected ? 'text-emerald-700' : 'text-amber-700'">{{ connectionNotice }}</p>
      <div v-if="isLoading" class="bg-white border border-gray-200 rounded-lg p-10 text-center text-gray-500">
        正在加载拍卖信息...
      </div>

      <div v-else-if="auctionState?.session">
        <AuctionBoard
          :state="auctionState"
          viewer="captain"
          :my-team-id="myTeamId"
          :bid-amount="bidAmount"
          :interactive="canOperate"
          @increase-bid="increaseBid"
          @decrease-bid="decreaseBid"
          @update-bid-amount="updateBidAmount"
          @start-bid-edit="startBidEdit"
          @finish-bid-edit="finishBidEdit"
          @submit-bid="submitBid"
        />
      </div>

      <div v-else class="bg-white border border-gray-200 rounded-lg p-10 text-center">
        <h2 class="text-xl font-bold text-gray-900">暂无进行中的拍卖</h2>
        <p class="mt-2 text-sm text-gray-500">请等待管理员抽取队长并发放拍卖码。</p>
      </div>
    </main>
  </div>
</template>
