// @vitest-environment nuxt
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { setActivePinia, createPinia } from 'pinia'
import { useAuth } from '~/composables/useAuth'
import { useAuthStore } from '~/stores/auth'

// Mock du router : on ne veut pas tester la navigation, juste la logique du composable.
// Stub complet car Nuxt utilise afterEach/beforeResolve/etc en interne.
const pushMock = vi.fn().mockResolvedValue(undefined)
const fakeRouter = {
  push: pushMock,
  replace: pushMock,
  go: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  afterEach: () => () => {},
  beforeEach: () => () => {},
  beforeResolve: () => () => {},
  onError: () => () => {},
  isReady: () => Promise.resolve(),
  resolve: (to: any) => ({
    fullPath: typeof to === 'string' ? to : (to.path ?? '/'),
    path: typeof to === 'string' ? to : (to.path ?? '/'),
    query: {},
    hash: '',
    name: undefined,
    params: {},
    matched: [],
    meta: {},
    redirectedFrom: undefined,
    href: typeof to === 'string' ? to : (to.path ?? '/'),
  }),
  currentRoute: { value: { path: '/', fullPath: '/', query: {}, hash: '', name: undefined, params: {}, matched: [], meta: {} } },
  options: { routes: [] },
  hasRoute: () => false,
  getRoutes: () => [],
  addRoute: vi.fn(),
  removeRoute: vi.fn(),
}
mockNuxtImport('useRouter', () => () => fakeRouter)

// Nuxt 4 auto-importe $fetch depuis #build/fetch : vi.stubGlobal('$fetch') n'a
// plus d'effet. On mocke l'import et on delegue a l'implementation du test.
const fetchHolder = vi.hoisted(() => ({ impl: (() => Promise.reject(new Error('$fetch non stubbe'))) as (...args: unknown[]) => unknown }))
mockNuxtImport('$fetch', () => (...args: unknown[]) => fetchHolder.impl(...args))
function stubFetch(impl: (...args: unknown[]) => unknown) {
  fetchHolder.impl = impl
}

const fakeUser = {
  id: 'u-1',
  email: 'lo@test.fr',
  username: 'lo',
  displayName: null,
  avatarUrl: null,
  locale: 'fr' as const,
  bio: null,
  visibility: 'public' as const,
  emailVerified: false,
  hasPassword: true,
  onboardingCompleted: false,
  createdAt: new Date().toISOString(),
}

describe('useAuth', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.restoreAllMocks()
    pushMock.mockClear()
  })

  it('login stocke user + token et redirige vers /dashboard', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      user: fakeUser,
      accessToken: 'jwt-token',
    })
    stubFetch(fetchMock)

    const { login } = useAuth()
    await login('lo@test.fr', 'password123')

    const store = useAuthStore()
    expect(store.user).toEqual(fakeUser)
    expect(store.accessToken).toBe('jwt-token')
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/login'),
      expect.objectContaining({
        method: 'POST',
        body: { email: 'lo@test.fr', password: 'password123' },
        credentials: 'include',
      }),
    )
    expect(pushMock).toHaveBeenCalledWith('/dashboard')
  })

  it('login expose une erreur si l\'API renvoie 401', async () => {
    const apiError = Object.assign(new Error('Unauthorized'), {
      status: 401,
      data: { error: 'Email ou mot de passe incorrect' },
    })
    stubFetch(vi.fn().mockRejectedValue(apiError))

    const { login, error } = useAuth()
    await expect(login('lo@test.fr', 'wrong')).rejects.toThrow()
    expect(error.value).toBe('Email ou mot de passe incorrect')
  })

  it('register expose une erreur 409 personnalisée', async () => {
    const apiError = Object.assign(new Error('Conflict'), {
      status: 409,
      data: { error: 'duplicate' },
    })
    stubFetch(vi.fn().mockRejectedValue(apiError))

    const { register, error } = useAuth()
    await expect(register('lo', 'lo@test.fr', 'password123')).rejects.toThrow()
    expect(error.value).toBe('Cet email ou ce pseudo est déjà utilisé')
  })

  it('refreshTokens renvoie true et hydrate le store en cas de succès', async () => {
    stubFetch(vi.fn().mockResolvedValue({
      user: fakeUser,
      accessToken: 'new-jwt',
    }))

    const { refreshTokens } = useAuth()
    const result = await refreshTokens()

    expect(result).toBe(true)
    expect(useAuthStore().accessToken).toBe('new-jwt')
  })

  it('refreshTokens renvoie false et nettoie le store en cas d\'échec', async () => {
    const store = useAuthStore()
    store.setAuth(fakeUser, 'old-jwt')

    stubFetch(vi.fn().mockRejectedValue(new Error('401')))

    const { refreshTokens } = useAuth()
    const result = await refreshTokens()

    expect(result).toBe(false)
    expect(store.user).toBeNull()
    expect(store.accessToken).toBeNull()
  })

  it('loginWithOAuth expose un message friendly en cas d\'échec sans throw', async () => {
    const apiError = Object.assign(new Error('Bad Request'), {
      status: 400,
      data: { error: 'Provider google is not configured' },
    })
    stubFetch(vi.fn().mockRejectedValue(apiError))

    const { loginWithOAuth, error } = useAuth()
    // Ne doit PAS throw (l'appelant @click ne peut pas catch)
    await expect(loginWithOAuth('google')).resolves.toBeUndefined()
    expect(error.value).toBe('Connexion Google indisponible pour le moment')
  })

  it('loginWithOAuth ouvre une popup vers l\'URL du provider', async () => {
    stubFetch(vi.fn().mockResolvedValue({
      url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=...',
    }))

    // Stub de window.open : retourne un faux objet popup non fermé
    const fakePopup = { closed: false, close: vi.fn() } as unknown as Window
    const openMock = vi.fn().mockReturnValue(fakePopup)
    vi.stubGlobal('open', openMock)

    const { loginWithOAuth } = useAuth()
    await loginWithOAuth('google')

    expect(openMock).toHaveBeenCalledWith(
      expect.stringContaining('accounts.google.com'),
      'nq-oauth',
      expect.stringContaining('width=500'),
    )
  })

  it('loginWithOAuth fait un fallback en redirection complète si la popup est bloquée', async () => {
    stubFetch(vi.fn().mockResolvedValue({
      url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=...',
    }))

    // window.open retourne null = popup bloquée
    vi.stubGlobal('open', vi.fn().mockReturnValue(null))

    const locationStub = { href: '', origin: 'http://localhost:3001' }
    Object.defineProperty(window, 'location', {
      writable: true,
      value: locationStub,
    })

    const { loginWithOAuth } = useAuth()
    await loginWithOAuth('google')

    expect(locationStub.href).toContain('accounts.google.com')
  })

  it('logout vide le store même si l\'API échoue', async () => {
    const store = useAuthStore()
    store.setAuth(fakeUser, 'jwt')

    stubFetch(vi.fn().mockRejectedValue(new Error('network')))

    const { logout } = useAuth()
    await logout()

    expect(store.user).toBeNull()
    expect(store.accessToken).toBeNull()
  })

  it('fetchMe stocke le user et le token quand fourni', async () => {
    stubFetch(vi.fn().mockResolvedValue(fakeUser))

    const { fetchMe } = useAuth()
    const result = await fetchMe('jwt-from-oauth')

    expect(result).toEqual(fakeUser)
    const store = useAuthStore()
    expect(store.user).toEqual(fakeUser)
    expect(store.accessToken).toBe('jwt-from-oauth')
  })

  it('fetchMe nettoie le store si l\'API renvoie une erreur', async () => {
    const store = useAuthStore()
    store.setAuth(fakeUser, 'old-jwt')

    stubFetch(vi.fn().mockRejectedValue(new Error('401')))

    const { fetchMe } = useAuth()
    const result = await fetchMe('jwt-from-oauth')

    expect(result).toBeNull()
    expect(store.user).toBeNull()
    expect(store.accessToken).toBeNull()
  })

  it('fetchMe sans token ni store retourne null sans appeler l\'API', async () => {
    const fetchMock = vi.fn()
    stubFetch(fetchMock)

    const { fetchMe } = useAuth()
    const result = await fetchMe()

    expect(result).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  // ── Compte en grâce de suppression ─────────────────────
  describe('compte en grâce de suppression', () => {
    const t = (key: string) => {
      const i18n = useNuxtApp().$i18n
      return i18n ? i18n.t(key) : key
    }

    function apiError(status: number, data?: Record<string, unknown>) {
      return Object.assign(new Error(`HTTP ${status}`), { status, data })
    }

    it('login 403 accountPendingDeletion expose le jeton de restauration, sans message d\'erreur', async () => {
      stubFetch(vi.fn().mockRejectedValue(apiError(403, {
        error: 'accountPendingDeletion',
        restoreToken: 'rt-123',
        purgeAfter: '2027-01-20T10:00:00.000Z',
      })))
      const { login, error, pendingDeletion } = useAuth()
      await expect(login('lo@test.fr', 'motdepasse1')).rejects.toThrow()
      expect(pendingDeletion.value).toEqual({ restoreToken: 'rt-123', purgeAfter: '2027-01-20T10:00:00.000Z' })
      expect(error.value).toBeNull()
      expect(useAuthStore().isAuthenticated).toBe(false)
    })

    it('restoreAccount envoie le jeton, ouvre la session et mène au tableau de bord', async () => {
      const fetchMock = vi.fn()
        .mockRejectedValueOnce(apiError(403, { error: 'accountPendingDeletion', restoreToken: 'rt-123', purgeAfter: null }))
        .mockResolvedValueOnce({ user: fakeUser, accessToken: 'jwt-restaure' })
      stubFetch(fetchMock)
      const { login, restoreAccount, pendingDeletion } = useAuth()
      await login('lo@test.fr', 'motdepasse1').catch(() => {})

      await expect(restoreAccount()).resolves.toBe(true)
      expect(fetchMock).toHaveBeenLastCalledWith(
        expect.stringMatching(/\/api\/auth\/restore$/),
        expect.objectContaining({ method: 'POST', body: { restoreToken: 'rt-123' } }),
      )
      expect(useAuthStore().accessToken).toBe('jwt-restaure')
      expect(pendingDeletion.value).toBeNull()
      expect(pushMock).toHaveBeenCalledWith('/dashboard')
    })

    it.each([
      [401, 'account.pending.expired'],
      [410, 'account.pending.gone'],
    ])('restoreAccount %i affiche %s et n\'ouvre pas de session', async (status, cle) => {
      stubFetch(vi.fn()
        .mockRejectedValueOnce(apiError(403, { error: 'accountPendingDeletion', restoreToken: 'rt-123' }))
        .mockRejectedValueOnce(apiError(status)))
      const { login, restoreAccount, restoreError } = useAuth()
      await login('lo@test.fr', 'motdepasse1').catch(() => {})

      await expect(restoreAccount()).resolves.toBe(false)
      expect(restoreError.value).toBe(t(cle))
      expect(useAuthStore().isAuthenticated).toBe(false)
    })

    async function oauthMessage(data: Record<string, unknown>) {
      stubFetch(vi.fn().mockResolvedValue({ url: 'https://accounts.google.com/o/oauth2/v2/auth' }))
      vi.stubGlobal('open', vi.fn().mockReturnValue({ closed: false, close: vi.fn() }))
      const auth = useAuth()
      await auth.loginWithOAuth('google')
      window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, data }))
      await new Promise(resolve => setTimeout(resolve, 0))
      return auth
    }

    it('OAuth account_pending_deletion avec jeton ouvre le panneau de restauration', async () => {
      const { pendingDeletion, error } = await oauthMessage({
        type: 'nq-oauth-error', code: 'account_pending_deletion', restoreToken: 'rt-oauth',
      })
      expect(pendingDeletion.value).toEqual({ restoreToken: 'rt-oauth', purgeAfter: null })
      expect(error.value).toBeNull()
    })

    it('OAuth account_exists affiche son message dédié, pas le message générique', async () => {
      const { error, pendingDeletion } = await oauthMessage({ type: 'nq-oauth-error', code: 'account_exists' })
      expect(error.value).toBe(t('account.oauth.accountExists'))
      expect(error.value).not.toBe(t('account.oauth.generic'))
      expect(pendingDeletion.value).toBeNull()
    })
  })
})
