<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { ArrowDownWideNarrow, CheckCircle2, ExternalLink, Eye, Medal, Pencil, Plus, RotateCw, Search, Trash2, Trophy, X } from 'lucide-vue-next'
import HonorEditor from './HonorEditor.vue'
import HonorTeamCard from './HonorTeamCard.vue'
import { deleteHonor, getHonors, honorError, saveHonor } from '../../api/champions'
import type { HonorEdition, HonorRecord } from '../../types/honor'
import { matchesHonorSearch } from '../../utils/honorSearch'
import './honor.css'

const honors = ref<HonorRecord[]>([])
const loading = ref(true)
const loadError = ref('')
const search = ref('')
const editorOpen = ref(false)
const editingEntry = ref<HonorRecord | null>(null)
const saving = ref(false)
const saveError = ref('')
const previewEntry = ref<HonorRecord | null>(null)
const deleteEntry = ref<HonorRecord | null>(null)
const deleting = ref(false)
const deleteError = ref('')
const previewDialog = ref<HTMLDialogElement | null>(null)
const deleteDialog = ref<HTMLDialogElement | null>(null)
const message = ref('')
let messageTimer: ReturnType<typeof setTimeout> | undefined
const sortedHonors = computed(() => [...honors.value].sort((a, b) => b.edition - a.edition))
const filteredHonors = computed(() => sortedHonors.value.filter(entry => {
  const keyword = search.value.trim().toLowerCase()
  return matchesHonorSearch(entry, search.value) ||
    [entry.mode, entry.champion.captain, entry.runnerUp.captain].some(value => value.toLowerCase().includes(keyword))
}))

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    honors.value = await getHonors(true)
  } catch (error) {
    loadError.value = honorError(error, '荣誉栏加载失败，请稍后重试')
  } finally {
    loading.value = false
  }
}

function edit(entry: HonorRecord | null = null) {
  editingEntry.value = entry
  saveError.value = ''
  editorOpen.value = true
}

function notify(text: string) {
  message.value = text
  clearTimeout(messageTimer)
  messageTimer = setTimeout(() => { message.value = '' }, 3000)
}

async function save(entry: HonorEdition) {
  if (saving.value) return
  saving.value = true
  saveError.value = ''
  try {
    const saved = await saveHonor(entry, editingEntry.value?.id)
    honors.value = [...honors.value.filter(item => item.id !== saved.id), saved]
    editorOpen.value = false
    notify(`第 ${saved.edition} 届荣誉栏已保存`)
  } catch (error) {
    saveError.value = honorError(error, '保存荣誉栏失败，请稍后重试')
  } finally {
    saving.value = false
  }
}

async function preview(entry: HonorRecord) {
  previewEntry.value = entry
  await nextTick()
  previewDialog.value?.showModal()
}

async function confirmDelete(entry: HonorRecord) {
  deleteEntry.value = entry
  deleteError.value = ''
  await nextTick()
  deleteDialog.value?.showModal()
}

async function remove() {
  const entry = deleteEntry.value
  if (!entry || deleting.value) return
  deleting.value = true
  deleteError.value = ''
  try {
    await deleteHonor(entry.id)
    honors.value = honors.value.filter(item => item.id !== entry.id)
    deleteDialog.value?.close()
    notify(`第 ${entry.edition} 届荣誉栏已删除`)
  } catch (error) {
    deleteError.value = honorError(error, '删除荣誉栏失败，请稍后重试')
  } finally {
    deleting.value = false
  }
}

onMounted(load)
onBeforeUnmount(() => clearTimeout(messageTimer))
</script>

<template>
  <section class="honor-feature">
    <header class="admin-page-heading">
      <div><h1>荣誉墙管理</h1><p>历届赛事 · 冠亚军档案</p></div>
      <div class="header-actions">
        <RouterLink to="/honors" target="_blank" rel="noopener" class="button secondary"><ExternalLink :size="16" />查看荣誉墙</RouterLink>
        <button class="button primary" :disabled="loading || !!loadError" @click="edit()"><Plus :size="18" />新增荣誉栏</button>
      </div>
    </header>
    <div class="admin-list-toolbar">
      <div class="section-label">荣誉栏 <span>{{ honors.length }}</span></div>
      <label class="search-input"><Search :size="17" /><input v-model="search" type="search" aria-label="搜索届数或队伍" placeholder="搜索届数、队伍或游戏模式" /></label>
    </div>
    <div v-if="loading" class="empty-state" role="status">荣誉栏加载中…</div>
    <div v-else-if="loadError" class="empty-state" role="alert">
      <p>{{ loadError }}</p><button class="button secondary" @click="load"><RotateCw :size="16" />重新加载</button>
    </div>
    <div v-else-if="filteredHonors.length" class="honor-table-wrap">
      <table class="honor-table">
        <thead><tr>
          <th scope="col">赛事届数</th><th scope="col">游戏模式</th>
          <th scope="col"><span><Trophy :size="15" />冠军队伍</span></th>
          <th scope="col"><span><Medal :size="15" />亚军队伍</span></th>
          <th scope="col" class="actions-column">操作</th>
        </tr></thead>
        <tbody>
          <tr v-for="entry in filteredHonors" :key="entry.id">
            <td><strong class="table-edition">第 {{ entry.edition }} 届</strong><span v-if="entry.id === sortedHonors[0]?.id" class="latest-text">最新一届</span></td>
            <td><span class="table-mode">{{ entry.mode }}</span></td>
            <td>
              <strong class="table-team-name">{{ entry.champion.name }}<span class="team-size-text">{{ entry.champion.members.length + 1 }} 人</span></strong>
              <span class="table-captain">队长 {{ entry.champion.captain }}</span>
            </td>
            <td>
              <strong class="table-team-name">{{ entry.runnerUp.name }}<span class="team-size-text">{{ entry.runnerUp.members.length + 1 }} 人</span></strong>
              <span class="table-captain">队长 {{ entry.runnerUp.captain }}</span>
            </td>
            <td><div class="row-actions">
              <button class="icon-button" :title="`查看第 ${entry.edition} 届阵容`" :aria-label="`查看第 ${entry.edition} 届阵容`" @click="preview(entry)"><Eye :size="17" /></button>
              <button class="icon-button edit-button" :title="`编辑第 ${entry.edition} 届`" :aria-label="`编辑第 ${entry.edition} 届`" @click="edit(entry)"><Pencil :size="16" /></button>
              <button class="icon-button delete-button" :title="`删除第 ${entry.edition} 届`" :aria-label="`删除第 ${entry.edition} 届`" @click="confirmDelete(entry)"><Trash2 :size="16" /></button>
            </div></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else class="empty-state admin-empty">
      <Trophy :size="36" /><h2>{{ search ? '未找到匹配的荣誉栏' : '暂无荣誉栏' }}</h2>
      <button v-if="search" class="button secondary" @click="search = ''">清除搜索</button>
      <button v-else class="button primary" @click="edit()"><Plus :size="17" />新增荣誉栏</button>
    </div>
    <div v-if="!loading && !loadError" class="table-footer"><span>共 {{ filteredHonors.length }} 个荣誉栏</span><span><ArrowDownWideNarrow :size="14" />届数倒序</span></div>
    <div class="toast-region" role="status" aria-live="polite"><div v-if="message" class="success-toast"><CheckCircle2 :size="18" />{{ message }}</div></div>
    <HonorEditor v-if="editorOpen" :entry="editingEntry" :existing="honors" :saving="saving" :server-error="saveError" @close="editorOpen = false" @save="save" />
    <dialog v-if="previewEntry" ref="previewDialog" class="honor-dialog preview-dialog" aria-labelledby="honor-preview-title" @close="previewEntry = null">
      <header class="dialog-header">
        <div><span class="eyebrow">{{ previewEntry.mode }}</span><h2 id="honor-preview-title">第 {{ previewEntry.edition }} 届 · 获奖阵容</h2></div>
        <button class="icon-button" title="关闭" aria-label="关闭" @click="previewDialog?.close()"><X :size="20" /></button>
      </header>
      <div class="award-grid"><HonorTeamCard :team="previewEntry.champion" champion /><HonorTeamCard :team="previewEntry.runnerUp" /></div>
    </dialog>
    <dialog v-if="deleteEntry" ref="deleteDialog" class="honor-dialog delete-dialog" aria-labelledby="honor-delete-title" @close="deleteEntry = null" @cancel="event => { if (deleting) event.preventDefault() }">
      <div class="delete-dialog-icon"><Trash2 :size="24" /></div>
      <h2 id="honor-delete-title">删除第 {{ deleteEntry.edition }} 届荣誉栏？</h2>
      <p>该届冠亚军记录将从荣誉墙移除，此操作不可撤销。</p>
      <p v-if="deleteError" class="form-error" role="alert">{{ deleteError }}</p>
      <footer class="dialog-footer">
        <button class="button secondary" autofocus :disabled="deleting" @click="deleteDialog?.close()">取消</button>
        <button class="button danger" :disabled="deleting" @click="remove"><Trash2 :size="16" />{{ deleting ? '删除中…' : '确认删除' }}</button>
      </footer>
    </dialog>
  </section>
</template>
