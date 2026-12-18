// Suppression du compte depuis le profil (DELETE /users/me). La confirmation est
// le mot de passe si le compte en a un, sinon le pseudo recopié. L'API répond
// 403 invalidConfirmation à une confirmation refusée : jamais 401, pour que
// useAuthFetch ne la prenne pas pour un jeton expiré et ne relance pas de refresh.

interface DeletionResult {
  deletedAt: string
  purgeAfter: string
}

export function useAccountDeletion() {
  const store = useAuthStore()
  const { authFetch, apiBase } = useAuthFetch()

  const confirmation = ref('')
  const submitting = ref(false)
  const fieldError = ref<string | null>(null)
  const formError = ref<string | null>(null)

  const usesPassword = computed(() => store.user?.hasPassword === true)

  function reset() {
    confirmation.value = ''
    fieldError.value = null
    formError.value = null
  }

  async function submit(): Promise<void> {
    if (submitting.value) return
    fieldError.value = null
    formError.value = null
    if (!confirmation.value) {
      fieldError.value = usesPassword.value
        ? 'auth.validation.passwordRequired'
        : 'account.deletion.usernameRequired'
      return
    }
    submitting.value = true
    try {
      const body = usesPassword.value
        ? { password: confirmation.value }
        : { confirmUsername: confirmation.value }
      const result = await authFetch<DeletionResult>(`${apiBase}/api/users/me`, {
        method: 'DELETE',
        body,
      })
      // Sessions et jetons sont révoqués côté API : on oublie la session locale.
      store.clearAuth()
      await navigateTo({ path: '/auth/login', query: { deleted: result.purgeAfter } })
    } catch (err: any) {
      const status = err?.status ?? err?.statusCode ?? err?.response?.status
      if (status === 403 && err?.data?.error === 'invalidConfirmation') {
        fieldError.value = usesPassword.value
          ? 'account.deletion.wrongPassword'
          : 'account.deletion.wrongUsername'
      } else if (status === 429) {
        formError.value = 'account.errors.rateLimited'
      } else if (status === 401) {
        // Session perdue : useAuthFetch a déjà renvoyé vers la connexion.
      } else if (status === undefined) {
        formError.value = 'account.errors.network'
      } else {
        formError.value = 'account.errors.unknown'
      }
    } finally {
      submitting.value = false
    }
  }

  return { confirmation, submitting, fieldError, formError, usesPassword, reset, submit }
}
