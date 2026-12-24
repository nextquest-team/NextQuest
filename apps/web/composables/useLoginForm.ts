export function useLoginForm() {
  const { t, locale } = useI18n()
  const route = useRoute()
  const {
    login, loginWithOAuth, isLoading, error,
    pendingDeletion, restoreError, isRestoring, restoreAccount,
  } = useAuth()

  // Arrivée après une suppression de compte (profil) : /auth/login?deleted=<purgeAfter ISO>.
  const deletedUntil = computed(() => {
    const raw = route.query.deleted
    if (typeof raw !== 'string') return null
    const date = new Date(raw)
    if (Number.isNaN(date.getTime())) return null
    return date.toLocaleDateString(locale.value, { day: 'numeric', month: 'long', year: 'numeric' })
  })

  const email = ref('')
  const password = ref('')
  const form = ref<{ validate: () => Promise<{ valid: boolean }> } | null>(null)

  const emailRules = [
    (v: string) => !!v || t('auth.validation.emailRequired'),
    (v: string) => /.+@.+\..+/.test(v) || t('auth.validation.emailInvalid'),
  ]

  const passwordRules = [
    (v: string) => !!v || t('auth.validation.passwordRequired'),
    (v: string) => v.length >= 8 || t('auth.validation.passwordMin'),
  ]

  async function handleLogin() {
    const { valid } = await form.value!.validate()
    if (!valid) return
    try {
      await login(email.value, password.value)
    } catch {
      // L'erreur est déjà gérée dans useAuth et exposée via `error`
    }
  }

  return {
    email,
    password,
    form,
    emailRules,
    passwordRules,
    isLoading,
    error,
    loginWithOAuth,
    handleLogin,
    pendingDeletion,
    restoreError,
    isRestoring,
    restoreAccount,
    deletedUntil,
  }
}
