export interface HonorTeam {
  name: string
  captain: string
  members: string[]
}

export interface HonorEdition {
  edition: number
  mode: string
  champion: HonorTeam
  runnerUp: HonorTeam
}

export interface HonorRecord extends HonorEdition {
  id: number
}

export const MAX_EDITION = 9999
