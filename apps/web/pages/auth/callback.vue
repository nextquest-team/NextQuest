<script setup lang="ts">
import { oauthErrorKey } from '~/composables/useAuth'

// Page d'atterrissage après un flow OAuth (Google, Microsoft).
// L'API redirige ici avec ?token=<jwt> (succès, refresh token en cookie httpOnly)
// ou ?error=<code> (et &restore_token=<jwt> pour un compte en grâce de suppression).
//
// Deux contextes possibles :
// 1. Popup (cas standard) : on postMessage le résultat au parent et on ferme
// 2. Plein écran (fallback popup bloquée) : on termine le flow ici

definePageMeta({ layout: false })
useNoReferrer()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const { fetchMe, pendingDeletion, restoreError, isRestoring, restoreAccount, setPendingDeletion } = useAuth()

const errorKey = ref<string | null>(null)
const accountExists = computed(() => errorKey.value === 'account.oauth.accountExists')

function isInPopup(): boolean {
  try {
    return !!window.opener && window.opener !== window && !window.opener.closed
  } catch {
    return false
  }
}

function queryString(name: string): string | undefined {
  const value = route.query[name]
  return typeof value === 'string' && value ? value : undefined
}

onMounted(async () => {
  const code = queryString('error')
  const restoreToken = queryString('restore_token')
  const token = queryString('token')

  // Cas 1 : popup → le parent affiche le résultat (useAuth.loginWithOAuth)
  if (isInPopup()) {
    const message = code
      ? { type: 'nq-oauth-error', code, restoreToken }
      : token
        ? { type: 'nq-oauth-success', token }
        : { type: 'nq-oauth-error', code: 'missing_token' }
    window.opener.postMessage(message, window.location.origin)
    window.close()
    return
  }

  // Cas 2 : plein écran
  if (code === 'account_pending_deletion' && restoreToken) {
    setPendingDeletion({ restoreToken, purgeAfter: null })
    return
  }
  if (code) {
    errorKey.value = oauthErrorKey(code)
    return
  }
  if (!token) {
    errorKey.value = 'account.oauth.missingToken'
    return
  }

  const user = await fetchMe(token)
  if (!user) {
    errorKey.value = 'account.oauth.profileFailed'
    return
  }

  await router.replace('/dashboard')
})
</script>

<template>
  <div class="callback-page">
    <div v-if="pendingDeletion" class="callback-column">
      <AuthPendingDeletionPanel
        :purge-after="pendingDeletion.purgeAfter"
        :error="restoreError"
        :loading="isRestoring"
        @restore="restoreAccount"
      />
      <NuxtLink to="/auth/login" class="callback-link">{{ t('account.backToLogin') }}</NuxtLink>
    </div>

    <div v-else-if="errorKey" class="callback-column">
      <AccountNotice tone="error">
        <p>{{ t(errorKey) }}</p>
      </AccountNotice>
      <NuxtLink v-if="accountExists" to="/auth/forgot-password" class="callback-link">
        {{ t('account.oauth.resetPassword') }}
      </NuxtLink>
      <UiPatchButton variant="primary" block @click="navigateTo('/auth/login')">
        {{ t('account.backToLogin') }}
      </UiPatchButton>
    </div>

    <div v-else class="callback-loading" role="status">
      <v-progress-circular :aria-label="t('account.oauth.loading')" indeterminate color="primary" size="48" />
      <p>{{ t('account.oauth.loading') }}</p>
    </div>
  </div>
</template>

<style scoped>
.callback-page {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2rem 1.5rem;
  font-family: var(--nq-font);
  color: var(--nq-brown-dark);
}

.callback-column {
  width: 100%;
  max-width: 420px;
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}

.callback-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1.5rem;
  text-align: center;
}

.callback-link {
  align-self: center;
  padding: 0.6rem 0;
  color: var(--nq-red);
  font-variant: small-caps;
  font-size: 1rem;
  letter-spacing: 0.04em;
  text-underline-offset: 3px;
}

.callback-link:hover { color: var(--nq-red-dark); }
</style>
