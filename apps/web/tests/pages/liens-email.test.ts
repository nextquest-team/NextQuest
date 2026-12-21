// @vitest-environment nuxt
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { setActivePinia, createPinia } from 'pinia'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import VerifyEmailPage from '~/pages/auth/verify-email.vue'
import ResetPasswordPage from '~/pages/auth/reset-password.vue'

// Pages ouvertes depuis un lien reçu par email. Frontières mockées : le réseau
// ($fetch), la route (jeton dans l'URL), la navigation et les traductions.
const vuetify = createVuetify({ components, directives })

const fetchMock = vi.hoisted(() => vi.fn())
mockNuxtImport('$fetch', () => fetchMock)
const routeHolder = vi.hoisted(() => ({ query: {} as Record<string, string> }))
mockNuxtImport('useRoute', () => () => routeHolder)
mockNuxtImport('navigateTo', () => vi.fn())
mockNuxtImport('useI18n', () => () => ({ t: (key: string) => key }))

const stubs = {
  NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
  UiPageHeader: { template: '<div />' },
  VIcon: { template: '<span />' },
}

function mountPage(page: typeof VerifyEmailPage) {
  return mount(page, { global: { plugins: [vuetify], stubs } })
}

describe('page de validation d\'adresse', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    fetchMock.mockReset().mockResolvedValue({})
    routeHolder.query = {}
  })

  it('un lien sans jeton affiche l\'état « lien invalide » sans appeler l\'API', async () => {
    const wrapper = mountPage(VerifyEmailPage)
    await flushPromises()
    expect(wrapper.text()).toContain('account.verify.invalid')
    expect(wrapper.text()).not.toContain('account.verify.submit')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('ouvrir le lien ne valide rien : aucun appel avant le clic', async () => {
    routeHolder.query = { token: 'jeton-abc' }
    const wrapper = mountPage(VerifyEmailPage)
    await flushPromises()
    expect(wrapper.text()).toContain('account.verify.submit')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('le bouton envoie le jeton de l\'URL à verify-email puis affiche le succès', async () => {
    routeHolder.query = { token: 'jeton-abc' }
    const wrapper = mountPage(VerifyEmailPage)
    await flushPromises()
    await wrapper.findAll('button').find(b => b.text().includes('account.verify.submit'))!.trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/auth\/verify-email$/),
      { method: 'POST', body: { token: 'jeton-abc' } },
    )
    expect(wrapper.text()).toContain('account.verify.success')
  })
})

describe('page de réinitialisation du mot de passe', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    fetchMock.mockReset().mockResolvedValue({})
    routeHolder.query = {}
  })

  it('un lien sans jeton n\'affiche pas le formulaire et propose un nouveau lien', async () => {
    const wrapper = mountPage(ResetPasswordPage)
    await flushPromises()
    expect(wrapper.text()).toContain('account.reset.invalid')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.find('a[href="/auth/forgot-password"]').exists()).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('avec un jeton, le formulaire s\'affiche sans appel à l\'ouverture', async () => {
    routeHolder.query = { token: 'jeton-abc' }
    const wrapper = mountPage(ResetPasswordPage)
    await flushPromises()
    expect(wrapper.find('form').exists()).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
