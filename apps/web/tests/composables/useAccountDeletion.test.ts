// @vitest-environment nuxt
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { setActivePinia, createPinia } from 'pinia'
import { useAccountDeletion } from '~/composables/useAccountDeletion'
import { useAuthStore } from '~/stores/auth'

// Frontières mockées : l'appel HTTP authentifié et la navigation.
const authFetchMock = vi.hoisted(() => vi.fn())
mockNuxtImport('useAuthFetch', () => () => ({
  authFetch: authFetchMock,
  apiBase: 'http://api.test',
}))
const navigateToMock = vi.hoisted(() => vi.fn())
mockNuxtImport('navigateTo', () => navigateToMock)

const baseUser = {
  id: 'u-1',
  email: 'lo@test.fr',
  username: 'lo',
  displayName: null,
  avatarUrl: null,
  locale: 'fr' as const,
  bio: null,
  visibility: 'public' as const,
  emailVerified: true,
  hasPassword: true,
  onboardingCompleted: true,
  createdAt: '2026-01-01T00:00:00.000Z',
}

function connect(hasPassword: boolean) {
  useAuthStore().setAuth({ ...baseUser, hasPassword }, 'jwt')
}

function apiError(status: number, data?: Record<string, unknown>) {
  return Object.assign(new Error(`HTTP ${status}`), { status, data })
}

describe('useAccountDeletion', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    authFetchMock.mockReset()
    navigateToMock.mockReset()
  })

  it('un compte avec mot de passe envoie { password } en DELETE /users/me', async () => {
    connect(true)
    authFetchMock.mockResolvedValue({ deletedAt: '2026-12-21T10:00:00.000Z', purgeAfter: '2027-01-20T10:00:00.000Z' })
    const d = useAccountDeletion()
    d.confirmation.value = 'motdepasse1'
    await d.submit()
    expect(authFetchMock).toHaveBeenCalledWith('http://api.test/api/users/me', {
      method: 'DELETE',
      body: { password: 'motdepasse1' },
    })
  })

  it('un compte OAuth seul envoie { confirmUsername } avec le pseudo recopié', async () => {
    connect(false)
    authFetchMock.mockResolvedValue({ deletedAt: '2026-12-21T10:00:00.000Z', purgeAfter: '2027-01-20T10:00:00.000Z' })
    const d = useAccountDeletion()
    d.confirmation.value = 'lo'
    await d.submit()
    expect(authFetchMock).toHaveBeenCalledWith('http://api.test/api/users/me', {
      method: 'DELETE',
      body: { confirmUsername: 'lo' },
    })
  })

  it('après la suppression, la session locale est oubliée et la connexion affiche la date de purge', async () => {
    connect(true)
    authFetchMock.mockResolvedValue({ deletedAt: '2026-12-21T10:00:00.000Z', purgeAfter: '2027-01-20T10:00:00.000Z' })
    const d = useAccountDeletion()
    d.confirmation.value = 'motdepasse1'
    await d.submit()
    expect(useAuthStore().isAuthenticated).toBe(false)
    expect(navigateToMock).toHaveBeenCalledWith({
      path: '/auth/login',
      query: { deleted: '2027-01-20T10:00:00.000Z' },
    })
  })

  it('une confirmation vide ne part pas et marque le champ', async () => {
    connect(false)
    const d = useAccountDeletion()
    await d.submit()
    expect(authFetchMock).not.toHaveBeenCalled()
    expect(d.fieldError.value).toBe('account.deletion.usernameRequired')
  })

  it.each([
    [true, 'account.deletion.wrongPassword'],
    [false, 'account.deletion.wrongUsername'],
  ])('403 invalidConfirmation (mot de passe : %s) devient une erreur de champ %s, sans déconnexion', async (hasPassword, attendu) => {
    connect(hasPassword)
    authFetchMock.mockRejectedValue(apiError(403, { error: 'invalidConfirmation' }))
    const d = useAccountDeletion()
    d.confirmation.value = 'faux'
    await d.submit()
    expect(d.fieldError.value).toBe(attendu)
    expect(d.formError.value).toBeNull()
    expect(useAuthStore().isAuthenticated).toBe(true)
    expect(navigateToMock).not.toHaveBeenCalled()
  })

  it.each([
    ['403 pour une autre raison', apiError(403, { error: 'forbidden' }), 'account.errors.unknown'],
    ['429', apiError(429), 'account.errors.rateLimited'],
    ['coupure réseau', new TypeError('fetch failed'), 'account.errors.network'],
  ])('%s s\'affiche sur le formulaire, pas sur le champ', async (_cas, err, attendu) => {
    connect(true)
    authFetchMock.mockRejectedValue(err)
    const d = useAccountDeletion()
    d.confirmation.value = 'motdepasse1'
    await d.submit()
    expect(d.formError.value).toBe(attendu)
    expect(d.fieldError.value).toBeNull()
    expect(d.submitting.value).toBe(false)
  })
})
