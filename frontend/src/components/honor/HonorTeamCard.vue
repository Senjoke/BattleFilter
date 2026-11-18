<script setup lang="ts">
import { Crown, Medal, Trophy, Users } from 'lucide-vue-next'
import type { HonorTeam } from '../../types/honor'

defineProps<{ team: HonorTeam; champion?: boolean }>()
</script>

<template>
  <article class="honor-team" :class="champion ? 'team-gold' : 'team-silver'">
    <header class="team-heading">
      <div class="award-icon"><Trophy v-if="champion" :size="24" /><Medal v-else :size="24" /></div>
      <div class="team-identity">
        <span class="award-label">{{ champion ? '冠军' : '亚军' }}</span>
        <h3>{{ team.name }}</h3>
      </div>
      <span class="roster-count"><Users :size="14" />{{ team.members.length + 1 }} 人</span>
    </header>
    <div class="captain-line">
      <span class="captain-label"><Crown :size="15" />队长</span>
      <strong>{{ team.captain }}</strong>
    </div>
    <div class="member-heading">队员阵容</div>
    <ul class="team-roster">
      <li v-for="(member, index) in team.members" :key="index">
        <span class="member-number">{{ String(index + 1).padStart(2, '0') }}</span>
        <span>{{ member }}</span>
      </li>
    </ul>
  </article>
</template>
