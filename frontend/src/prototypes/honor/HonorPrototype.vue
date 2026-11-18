<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import {
  ArrowDownWideNarrow, Bell, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight,
  ExternalLink, Eye, Gamepad2, Gavel, Gift, LayoutGrid, Medal, Menu, Pencil,
  Plus, Search, Trash2, Trophy, Users, X
} from 'lucide-vue-next'
import HonorTeamCard from '../../components/honor/HonorTeamCard.vue'
import HonorEditor from '../../components/honor/HonorEditor.vue'
import { matchesHonorSearch } from '../../utils/honorSearch'
import { adminUrl, honors, persistHonors, publicUrl, sortedHonors, type HonorEdition } from './data'

defineProps<{ isAdmin: boolean }>()
const collapsed = ref(false)
const mobileMenu = ref(false)
const modeFilter = ref('')
const search = ref('')
const editorOpen = ref(false)
const editingEntry = ref<HonorEdition | null>(null)
const previewEntry = ref<HonorEdition | null>(null)
const deleteEntry = ref<HonorEdition | null>(null)
const previewDialog = ref<HTMLDialogElement | null>(null)
const deleteDialog = ref<HTMLDialogElement | null>(null)
const message = ref('')
let messageTimer: ReturnType<typeof setTimeout> | undefined
const modes = computed(() => [...new Set(sortedHonors.value.map(entry => entry.mode))])
const publicEntries = computed(() => sortedHonors.value.filter(entry =>
  (!modeFilter.value || entry.mode === modeFilter.value) && matchesHonorSearch(entry, search.value)))
const adminEntries = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  return sortedHonors.value.filter(entry => [String(entry.edition), `第${entry.edition}届`, entry.mode,
    entry.champion.name, entry.runnerUp.name, entry.champion.captain, entry.runnerUp.captain]
    .some(value => value.toLowerCase().includes(keyword)))
})
const navigation = [
  { name: '报名大厅', icon: Users },
  { name: '分队管理（5V5）', icon: LayoutGrid },
  { name: '分队管理（6V6）', icon: LayoutGrid },
  { name: '拍卖分队', icon: Gavel },
  { name: '赛程安排', icon: CalendarDays },
  { name: '荣誉墙管理', icon: Trophy, active: true },
  { name: '赛事公告', icon: Bell },
  { name: '打赏管理', icon: Gift }
]

function edit(entry: HonorEdition | null = null) {
  editingEntry.value = entry
  editorOpen.value = true
}

function notify(text: string) {
  message.value = text
  clearTimeout(messageTimer)
  messageTimer = setTimeout(() => { message.value = '' }, 3000)
}

function save(entry: HonorEdition) {
  if (editingEntry.value) {
    honors.value = honors.value.map(item => item.edition === editingEntry.value?.edition ? entry : item)
  } else {
    honors.value.push(entry)
  }
  persistHonors()
  editorOpen.value = false
  notify(`第 ${entry.edition} 届荣誉栏已保存`)
}

async function preview(entry: HonorEdition) {
  previewEntry.value = entry
  await nextTick()
  previewDialog.value?.showModal()
}

async function confirmDelete(entry: HonorEdition) {
  deleteEntry.value = entry
  await nextTick()
  deleteDialog.value?.showModal()
}

function remove() {
  const edition = deleteEntry.value?.edition
  if (edition === undefined) return
  honors.value = honors.value.filter(entry => entry.edition !== edition)
  persistHonors()
  deleteDialog.value?.close()
  notify(`第 ${edition} 届荣誉栏已删除`)
}

onBeforeUnmount(() => clearTimeout(messageTimer))
</script>

<template>
  <div v-if="!isAdmin" class="public-page">
    <nav class="public-nav" aria-label="主导航">
      <div class="nav-inner">
        <a class="brand" href="/">BattleFilter</a>
        <div class="public-nav-links">
          <a href="/">报名大厅</a><a href="/board">赛事看板</a><a href="/auction-login">拍卖登陆</a><a :href="publicUrl" class="active" aria-current="page">荣誉墙</a>
        </div>
        <a :href="adminUrl" class="admin-link">管理后台</a>
      </div>
    </nav>
    <main class="honor-container">
      <header class="wall-heading">
        <div class="wall-title"><div class="wall-emblem"><Trophy :size="30" /></div><div><h1>荣誉墙</h1><p>每一届的荣耀，每一位并肩的队友。</p></div></div>
        <div class="wall-total"><strong>{{ honors.length }}</strong><span>届赛事荣誉</span></div>
      </header>
      <div class="wall-toolbar">
        <div class="section-label">历届荣誉 <span>{{ publicEntries.length }}</span></div>
        <div class="wall-filters"><span class="sort-label"><ArrowDownWideNarrow :size="15" />届数倒序</span><label class="search-input"><Search :size="17" /><input v-model="search" type="search" aria-label="搜索届数或队伍" placeholder="搜索届数或队伍名称" /></label><select v-model="modeFilter" aria-label="游戏模式筛选"><option value="">全部游戏模式</option><option v-for="mode in modes" :key="mode" :value="mode">{{ mode }}</option></select></div>
      </div>
      <div v-if="publicEntries.length" class="edition-list">
        <section v-for="entry in publicEntries" :key="entry.edition" class="edition-section" :aria-labelledby="`edition-${entry.edition}`">
          <header class="edition-heading"><div class="edition-title"><h2 :id="`edition-${entry.edition}`">第 <strong>{{ entry.edition }}</strong> 届</h2><span v-if="entry.edition === sortedHonors[0]?.edition" class="latest-badge">最新一届</span></div><span class="mode-label"><Gamepad2 :size="16" />{{ entry.mode }}</span></header>
          <div class="award-grid"><HonorTeamCard :team="entry.champion" champion /><HonorTeamCard :team="entry.runnerUp" /></div>
        </section>
      </div>
      <div v-else class="empty-state"><Trophy :size="40" /><h2>{{ modeFilter || search ? '暂无对应赛事' : '荣耀，静候揭晓' }}</h2><p>暂无荣誉记录</p><button v-if="modeFilter || search" class="button secondary" @click="modeFilter = ''; search = ''">查看全部</button></div>
      <div v-if="publicEntries.length" class="archive-end"><span></span>荣耀留档<span></span></div>
    </main>
    <footer class="prototype-footer">BattleFilter</footer>
  </div>

  <div v-else class="admin-layout" :class="{ 'sidebar-collapsed': collapsed }">
    <header class="mobile-admin-header"><span>赛事管理后台</span><button class="icon-button" :aria-label="mobileMenu ? '关闭菜单' : '展开菜单'" :aria-expanded="mobileMenu" @click="mobileMenu = !mobileMenu"><X v-if="mobileMenu" :size="22" /><Menu v-else :size="22" /></button></header>
    <button v-if="mobileMenu" class="sidebar-backdrop" aria-label="关闭菜单" @click="mobileMenu = false"></button>
    <aside class="admin-sidebar" :class="{ 'mobile-open': mobileMenu }">
      <div class="sidebar-heading"><h1 v-if="!collapsed">赛事管理后台</h1><button class="icon-button collapse-button" :title="collapsed ? '展开菜单' : '收缩菜单'" :aria-label="collapsed ? '展开菜单' : '收缩菜单'" @click="collapsed = !collapsed"><ChevronRight v-if="collapsed" :size="20" /><ChevronLeft v-else :size="20" /></button></div>
      <nav class="sidebar-nav" aria-label="后台导航"><a v-for="item in navigation" :key="item.name" :href="item.active ? adminUrl : '/admin'" :class="{ active: item.active }" :title="collapsed ? item.name : undefined" :aria-current="item.active ? 'page' : undefined" @click="event => { if (item.active) { event.preventDefault(); mobileMenu = false } }"><component :is="item.icon" :size="20" /><span>{{ item.name }}</span></a></nav>
      <div class="sidebar-bottom"><a :href="publicUrl" :title="collapsed ? '查看荣誉墙' : undefined"><ExternalLink :size="19" /><span>查看荣誉墙</span></a><a href="/" :title="collapsed ? '返回报名大厅' : undefined"><ExternalLink :size="19" /><span>返回报名大厅</span></a></div>
    </aside>
    <main class="admin-main">
      <div class="admin-breadcrumb">赛事管理<ChevronRight :size="13" /><span>荣誉墙</span></div>
      <header class="admin-page-heading"><div><h1>荣誉墙管理</h1><p>历届赛事 · 冠亚军档案</p></div><div class="header-actions"><a :href="publicUrl" target="_blank" rel="noopener" class="button secondary"><ExternalLink :size="16" />查看荣誉墙</a><button class="button primary" @click="edit()"><Plus :size="18" />新增荣誉栏</button></div></header>
      <div class="admin-list-toolbar"><div class="section-label">荣誉栏 <span>{{ honors.length }}</span></div><label class="search-input"><Search :size="17" /><input v-model="search" type="search" aria-label="搜索届数或队伍" placeholder="搜索届数、队伍或游戏模式" /></label></div>
      <div v-if="adminEntries.length" class="honor-table-wrap"><table class="honor-table"><thead><tr><th scope="col">赛事届数</th><th scope="col">游戏模式</th><th scope="col"><span><Trophy :size="15" />冠军队伍</span></th><th scope="col"><span><Medal :size="15" />亚军队伍</span></th><th scope="col" class="actions-column">操作</th></tr></thead><tbody><tr v-for="entry in adminEntries" :key="entry.edition"><td><strong class="table-edition">第 {{ entry.edition }} 届</strong><span v-if="entry.edition === sortedHonors[0]?.edition" class="latest-text">最新一届</span></td><td><span class="table-mode">{{ entry.mode }}</span></td><td><strong class="table-team-name">{{ entry.champion.name }}<span class="team-size-text">{{ entry.champion.members.length + 1 }} 人</span></strong><span class="table-captain">队长 {{ entry.champion.captain }}</span></td><td><strong class="table-team-name">{{ entry.runnerUp.name }}<span class="team-size-text">{{ entry.runnerUp.members.length + 1 }} 人</span></strong><span class="table-captain">队长 {{ entry.runnerUp.captain }}</span></td><td><div class="row-actions"><button class="icon-button" :title="`查看第 ${entry.edition} 届阵容`" :aria-label="`查看第 ${entry.edition} 届阵容`" @click="preview(entry)"><Eye :size="17" /></button><button class="icon-button edit-button" :title="`编辑第 ${entry.edition} 届`" :aria-label="`编辑第 ${entry.edition} 届`" @click="edit(entry)"><Pencil :size="16" /></button><button class="icon-button delete-button" :title="`删除第 ${entry.edition} 届`" :aria-label="`删除第 ${entry.edition} 届`" @click="confirmDelete(entry)"><Trash2 :size="16" /></button></div></td></tr></tbody></table></div>
      <div v-else class="empty-state admin-empty"><Trophy :size="36" /><h2>{{ search ? '未找到匹配的荣誉栏' : '暂无荣誉栏' }}</h2><button v-if="search" class="button secondary" @click="search = ''">清除搜索</button><button v-else class="button primary" @click="edit()"><Plus :size="17" />新增荣誉栏</button></div>
      <div class="table-footer"><span>共 {{ adminEntries.length }} 个荣誉栏</span><span><ArrowDownWideNarrow :size="14" />届数倒序</span></div>
    </main>
    <div class="toast-region" role="status" aria-live="polite"><div v-if="message" class="success-toast"><CheckCircle2 :size="18" />{{ message }}</div></div>
    <HonorEditor v-if="editorOpen" :entry="editingEntry" :existing="honors" @close="editorOpen = false" @save="save" />
    <dialog v-if="previewEntry" ref="previewDialog" class="honor-dialog preview-dialog" aria-labelledby="preview-title" @close="previewEntry = null"><header class="dialog-header"><div><span class="eyebrow">{{ previewEntry.mode }}</span><h2 id="preview-title">第 {{ previewEntry.edition }} 届 · 获奖阵容</h2></div><button class="icon-button" title="关闭" aria-label="关闭" @click="previewDialog?.close()"><X :size="20" /></button></header><div class="award-grid"><HonorTeamCard :team="previewEntry.champion" champion /><HonorTeamCard :team="previewEntry.runnerUp" /></div></dialog>
    <dialog v-if="deleteEntry" ref="deleteDialog" class="honor-dialog delete-dialog" aria-labelledby="delete-title" @close="deleteEntry = null"><div class="delete-dialog-icon"><Trash2 :size="24" /></div><h2 id="delete-title">删除第 {{ deleteEntry.edition }} 届荣誉栏？</h2><p>该届冠亚军记录将从荣誉墙移除，此操作不可撤销。</p><footer class="dialog-footer"><button class="button secondary" autofocus @click="deleteDialog?.close()">取消</button><button class="button danger" @click="remove"><Trash2 :size="16" />确认删除</button></footer></dialog>
  </div>
</template>
