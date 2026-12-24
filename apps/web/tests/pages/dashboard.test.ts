// @vitest-environment nuxt
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { setActivePinia, createPinia } from 'pinia'
import { createVuetify } from 'vuetify'
import DashboardPage from '~/pages/dashboard.vue'

// Casse attrapée : le tableau de bord, première page vue après l'inscription,
// n'utilise pas la mise en page qui porte le bandeau et perdrait le rappel.
const session = vi.hoisted(() => ({ user: null as Record<string, unknown> | null }))
mockNuxtImport('useAuthStore', () => () => session)
mockNuxtImport('useAuth', () => () => ({
  user: { value: session.user },
  logout: vi.fn(),
  fetchProfile: vi.fn(),
}))
mockNuxtImport('useI18n', () => () => ({ t: (key: string) => key }))

const stubs = {
  DashboardMobile: { template: '<div />' },
  DashboardDesktop: { template: '<div />' },
  DashboardOnboardingOverlay: { template: '<div />' },
  VIcon: { template: '<span />' },
}

describe('tableau de bord', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it.each([
    ['rappelle de valider une adresse non validée', false, true],
    ['ne rappelle rien quand l\'adresse est validée', true, false],
  ])('%s', async (_cas, emailVerified, attendu) => {
    session.user = { username: 'Joueur', email: 'joueur@example.test', emailVerified }
    const wrapper = mount(DashboardPage, { global: { plugins: [createVuetify()], stubs } })
    await flushPromises()
    expect(wrapper.text().includes('account.banner.text')).toBe(attendu)
  })
})
