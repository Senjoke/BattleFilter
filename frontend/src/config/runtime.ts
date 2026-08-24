export interface RuntimeConfig {
  apiBaseUrl: string
  tenantId: string
  contactLabel: string
  contactPlaceholder: string
  contactSearchPlaceholder: string
}

declare global {
  interface Window {
    APP_CONFIG?: Partial<RuntimeConfig>
  }
}

const appConfig = window.APP_CONFIG || {}
const contactLabel = appConfig.contactLabel || import.meta.env.VITE_CONTACT_LABEL || '微信昵称'

export const runtimeConfig: RuntimeConfig = {
  apiBaseUrl: appConfig.apiBaseUrl || import.meta.env.VITE_API_BASE_URL || '/api',
  tenantId: appConfig.tenantId || import.meta.env.VITE_TENANT_ID || 'default',
  contactLabel,
  contactPlaceholder: appConfig.contactPlaceholder || `请输入您的${contactLabel}`,
  contactSearchPlaceholder: appConfig.contactSearchPlaceholder || `搜索战网ID或${contactLabel}`,
}
