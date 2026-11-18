<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Check, Medal, Trophy, X } from 'lucide-vue-next'
import { MAX_EDITION, type HonorEdition } from '../../types/honor'

const props = defineProps<{ entry: HonorEdition | null; existing: HonorEdition[]; saving?: boolean; serverError?: string }>()
const emit = defineEmits<{ close: []; save: [entry: HonorEdition] }>()
const dialog = ref<HTMLDialogElement | null>(null)
const firstField = ref<HTMLInputElement | null>(null)
const error = ref('')
const errorElement = ref<HTMLElement | null>(null)
const edition = ref<number | string>(props.entry?.edition ?? Math.min(MAX_EDITION, Math.max(0, ...props.existing.map(item => item.edition)) + 1))
const mode = ref(props.entry?.mode ?? '')
const teams = ref((['champion', 'runnerUp'] as const).map(key => {
  const team = props.entry?.[key]
  return {
    key, name: team?.name ?? '', captain: team?.captain ?? '',
    size: team ? team.members.length + 1 : 5,
    members: Array.from({ length: 5 }, (_, index) => team?.members[index] ?? '')
  }
}))
const editing = computed(() => props.entry !== null)

watch(() => props.serverError, message => {
  if (message) void fail(message)
})

onMounted(() => {
  dialog.value?.showModal()
  firstField.value?.focus()
})

async function fail(message: string) {
  error.value = message
  await nextTick()
  errorElement.value?.focus()
}

function submit() {
  if (props.saving) return
  error.value = ''
  const numericEdition = Number(edition.value)
  if (!Number.isInteger(numericEdition) || numericEdition < 1 || numericEdition > MAX_EDITION) {
    void fail(`届数须为 1–${MAX_EDITION} 的整数`)
    return
  }
  if (props.existing.some(item => item.edition === numericEdition && item.edition !== props.entry?.edition)) {
    void fail(`第 ${numericEdition} 届已存在，请填写其他届数`)
    return
  }
  if (!mode.value.trim() || mode.value.trim().length > 30) {
    void fail('请填写游戏模式，最多 30 个字符')
    return
  }
  const result = teams.value.map(team => ({
    name: team.name.trim(), captain: team.captain.trim(),
    members: team.members.slice(0, team.size - 1).map(member => member.trim())
  }))
  for (const [index, team] of result.entries()) {
    const label = index === 0 ? '冠军' : '亚军'
    if (!team.name || team.name.length > 30) {
      void fail(`请填写${label}队伍名称，最多 30 个字符`)
      return
    }
    if ([team.captain, ...team.members].some(id => !id || id.length > 40)) {
      void fail(`请完整填写${label}队长和队员的战网 ID，每项最多 40 个字符`)
      return
    }
  }
  const allIds = result.flatMap(team => [team.captain, ...team.members]).map(id => id.toLowerCase())
  if (new Set(allIds).size !== allIds.length) {
    void fail('本届队长及队员的战网 ID 不可重复')
    return
  }
  emit('save', { edition: numericEdition, mode: mode.value.trim(), champion: result[0]!, runnerUp: result[1]! })
}
</script>

<template>
  <dialog ref="dialog" class="honor-dialog editor-dialog" aria-labelledby="editor-title" @close="emit('close')" @cancel="event => { if (saving) event.preventDefault() }" @click="event => { if (event.target === dialog && !saving) dialog?.close() }">
    <form novalidate @submit.prevent="submit">
      <header class="dialog-header">
        <div><span class="eyebrow">荣誉墙管理</span><h2 id="editor-title">{{ editing ? '编辑荣誉栏' : '新增荣誉栏' }}</h2></div>
        <button type="button" class="icon-button" title="关闭" aria-label="关闭" :disabled="saving" @click="dialog?.close()"><X :size="20" /></button>
      </header>
      <div class="dialog-body">
        <p v-if="error" ref="errorElement" class="form-error" role="alert" tabindex="-1">{{ error }}</p>
        <fieldset class="editor-fields" :disabled="saving">
        <div class="basic-fields">
          <label class="field">赛事届数 <span class="required">*</span>
            <span class="edition-input"><span>第</span><input ref="firstField" v-model="edition" type="number" min="1" :max="MAX_EDITION" step="1" required aria-label="赛事届数" /><span>届</span></span>
          </label>
          <label class="field">游戏模式 <span class="required">*</span>
            <input v-model="mode" type="text" maxlength="30" placeholder="例如：6V6 职责队列" required />
          </label>
        </div>
        <div class="team-fields">
          <fieldset v-for="team in teams" :key="team.key" :class="team.key === 'champion' ? 'edit-gold' : 'edit-silver'">
            <legend><Trophy v-if="team.key === 'champion'" :size="19" /><Medal v-else :size="19" />{{ team.key === 'champion' ? '冠军队伍' : '亚军队伍' }}</legend>
            <div class="team-size"><span>队伍人数（含队长）</span><div class="size-options" role="group" :aria-label="`${team.key === 'champion' ? '冠军' : '亚军'}队伍人数`">
              <label v-for="size in [5, 6]" :key="size" :class="{ selected: team.size === size }"><input v-model="team.size" type="radio" :name="`size-${team.key}`" :value="size" />{{ size }} 人</label>
            </div></div>
            <label class="field">队伍名称 <span class="required">*</span><input v-model="team.name" type="text" maxlength="30" placeholder="填写队伍名称" required /></label>
            <label class="field">队长战网 ID <span class="required">*</span><input v-model="team.captain" type="text" maxlength="40" placeholder="昵称#编号" required /></label>
            <label v-for="index in team.size - 1" :key="index" class="field member-field"><span>队员 {{ index }} <span class="required">*</span></span><input v-model="team.members[index - 1]" type="text" maxlength="40" :aria-label="`${team.key === 'champion' ? '冠军' : '亚军'}队员 ${index} 战网 ID`" placeholder="昵称#编号" required /></label>
          </fieldset>
        </div>
        </fieldset>
      </div>
      <footer class="dialog-footer"><button type="button" class="button secondary" :disabled="saving" @click="dialog?.close()">取消</button><button type="submit" class="button primary" :disabled="saving"><Check :size="16" />{{ saving ? '保存中…' : '保存荣誉栏' }}</button></footer>
    </form>
  </dialog>
</template>
