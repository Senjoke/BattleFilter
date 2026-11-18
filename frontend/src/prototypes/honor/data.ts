import { computed, ref } from 'vue'
import { MAX_EDITION, type HonorEdition, type HonorTeam } from '../../types/honor'
export type { HonorEdition } from '../../types/honor'
export const publicUrl = '/prototypes/honor-wall.html'
export const adminUrl = '/prototypes/honor-admin.html'
const storageKey = 'battlefilter:prototype:honor-wall:v1'

const examples: HonorEdition[] = [
  {
    edition: 12,
    mode: '6V6 职责队列',
    champion: {
      name: '破晓先锋', captain: '破晓#102938',
      members: ['长风#284619', '星野#318572', '白昼#460281', '南栀#571934', '回声#681205']
    },
    runnerUp: {
      name: '不落星辰', captain: '星河#203817',
      members: ['听雨#329406', '逐光#418520', '云川#587013', '青禾#620914', '远山#739162']
    }
  },
  {
    edition: 11,
    mode: '5V5 拍卖分队',
    champion: {
      name: '全员就位', captain: '临风#108346',
      members: ['初晴#289471', '知夏#340528', '扶光#478193', '听澜#569204']
    },
    runnerUp: {
      name: '最后一波', captain: '望舒#218746',
      members: ['陆离#304981', '北辰#472810', '时序#581092', '轻舟#692137']
    }
  },
  {
    edition: 10,
    mode: '5V5 职责队列',
    champion: {
      name: '逆风翻盘', captain: '无畏#194027',
      members: ['晴空#280136', '霁月#391285', '微光#460319', '流年#571028']
    },
    runnerUp: {
      name: '一路向前', captain: '启程#209481',
      members: ['明川#310752', '清和#420681', '九夏#537190', '以安#648203']
    }
  }
]

function isTeam(value: unknown): value is HonorTeam {
  if (!value || typeof value !== 'object') return false
  const team = value as HonorTeam
  return typeof team.name === 'string' && typeof team.captain === 'string' &&
    Array.isArray(team.members) && [4, 5].includes(team.members.length) &&
    team.members.every(member => typeof member === 'string')
}

function readExamples(): HonorEdition[] {
  try {
    const stored = localStorage.getItem(storageKey)
    if (stored !== null) {
      const parsed: unknown = JSON.parse(stored)
      if (Array.isArray(parsed) && parsed.every(item => item &&
        Number.isInteger(item.edition) && item.edition >= 1 && item.edition <= MAX_EDITION &&
        typeof item.mode === 'string' && isTeam(item.champion) && isTeam(item.runnerUp))) {
        return parsed
      }
    }
  } catch {
    // The standalone prototype can still render when browser storage is unavailable.
  }
  return structuredClone(examples)
}

// Only these standalone pages use this key; no production data or API is accessed.
export const honors = ref<HonorEdition[]>(readExamples())
export const sortedHonors = computed(() => [...honors.value].sort((a, b) => b.edition - a.edition))

export function persistHonors() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(honors.value))
  } catch {
    // Keep the current in-memory preview usable without persistence.
  }
}

window.addEventListener('storage', event => {
  if (event.key === storageKey || event.key === null) honors.value = readExamples()
})
