<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ArrowDownWideNarrow, Gamepad2, RotateCw, Search, Trophy } from 'lucide-vue-next'
import HonorTeamCard from '../components/honor/HonorTeamCard.vue'
import { getHonors, honorError } from '../api/champions'
import type { HonorRecord } from '../types/honor'
import { matchesHonorSearch } from '../utils/honorSearch'
import '../components/honor/honor.css'

const honors = ref<HonorRecord[]>([])
const loading = ref(true)
const loadError = ref('')
const search = ref('')
const modeFilter = ref('')
const sortedHonors = computed(() => [...honors.value].sort((a, b) => b.edition - a.edition))
const modes = computed(() => [...new Set(sortedHonors.value.map(entry => entry.mode))])
// Search and mode changes only filter the already loaded archive.
const filteredHonors = computed(() => sortedHonors.value.filter(entry =>
  (!modeFilter.value || entry.mode === modeFilter.value) && matchesHonorSearch(entry, search.value)))

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    honors.value = await getHonors()
  } catch (error) {
    loadError.value = honorError(error, '荣誉墙加载失败，请稍后重试')
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="honor-feature public-page">
    <main class="honor-container">
      <header class="wall-heading">
        <div class="wall-title">
          <div class="wall-emblem"><Trophy :size="30" /></div>
          <div><h1>荣誉墙</h1><p>每一届的荣耀，每一位并肩的队友。</p></div>
        </div>
        <div v-if="!loading && !loadError" class="wall-total">
          <strong>{{ honors.length }}</strong><span>届赛事荣誉</span>
        </div>
      </header>
      <div class="wall-toolbar">
        <div class="section-label">历届荣誉 <span>{{ filteredHonors.length }}</span></div>
        <div class="wall-filters">
          <span class="sort-label"><ArrowDownWideNarrow :size="15" />届数倒序</span>
          <label class="search-input">
            <Search :size="17" />
            <input v-model="search" type="search" aria-label="搜索届数或队伍" placeholder="搜索届数或队伍名称" />
          </label>
          <select v-model="modeFilter" aria-label="游戏模式筛选">
            <option value="">全部游戏模式</option>
            <option v-for="mode in modes" :key="mode" :value="mode">{{ mode }}</option>
          </select>
        </div>
      </div>
      <div v-if="loading" class="empty-state" role="status">荣誉加载中…</div>
      <div v-else-if="loadError" class="empty-state" role="alert">
        <p>{{ loadError }}</p>
        <button class="button secondary" @click="load"><RotateCw :size="16" />重新加载</button>
      </div>
      <div v-else-if="filteredHonors.length" class="edition-list">
        <section v-for="entry in filteredHonors" :key="entry.id" class="edition-section" :aria-labelledby="`edition-${entry.id}`">
          <header class="edition-heading">
            <div class="edition-title">
              <h2 :id="`edition-${entry.id}`">第 <strong>{{ entry.edition }}</strong> 届</h2>
              <span v-if="entry.id === sortedHonors[0]?.id" class="latest-badge">最新一届</span>
            </div>
            <span class="mode-label"><Gamepad2 :size="16" />{{ entry.mode }}</span>
          </header>
          <div class="award-grid">
            <HonorTeamCard :team="entry.champion" champion />
            <HonorTeamCard :team="entry.runnerUp" />
          </div>
        </section>
      </div>
      <div v-else class="empty-state">
        <Trophy :size="40" />
        <h2>{{ search || modeFilter ? '暂无对应赛事' : '荣耀，静候揭晓' }}</h2>
        <p>暂无荣誉记录</p>
        <button v-if="search || modeFilter" class="button secondary" @click="search = ''; modeFilter = ''">查看全部</button>
      </div>
      <div v-if="!loading && !loadError && filteredHonors.length" class="archive-end"><span></span>荣耀留档<span></span></div>
    </main>
  </div>
</template>
