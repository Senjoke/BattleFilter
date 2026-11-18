import type { HonorEdition } from '../types/honor'

const normalize = (value: string) => value.replace(/\s+/g, '').toLowerCase()

export function matchesHonorSearch(entry: HonorEdition, search: string): boolean {
  const keyword = normalize(search)
  return [String(entry.edition), `第${entry.edition}届`, entry.champion.name, entry.runnerUp.name]
    .some(value => normalize(value).includes(keyword))
}
