import { isAxiosError } from 'axios'
import request from './request'
import type { HonorEdition, HonorRecord } from '../types/honor'

interface Result<T> {
  success: boolean
  message: string
  data: T
}

export async function getHonors(admin = false): Promise<HonorRecord[]> {
  const result = await request.get<unknown, Result<HonorRecord[]>>(admin ? '/admin/champions' : '/champions')
  if (!result.success) throw new Error(result.message)
  return result.data
}

export async function saveHonor(entry: HonorEdition, id?: number): Promise<HonorRecord> {
  const result = id === undefined
    ? await request.post<unknown, Result<HonorRecord>>('/admin/champions', entry)
    : await request.put<unknown, Result<HonorRecord>>(`/admin/champions/${id}`, entry)
  if (!result.success) throw new Error(result.message)
  return result.data
}

export async function deleteHonor(id: number): Promise<void> {
  const result = await request.delete<unknown, Result<{ id: number }>>(`/admin/champions/${id}`)
  if (!result.success) throw new Error(result.message)
}

export function honorError(error: unknown, fallback: string): string {
  if (isAxiosError<{ message?: string }>(error)) return error.response?.data?.message || fallback
  return error instanceof Error ? error.message : fallback
}
