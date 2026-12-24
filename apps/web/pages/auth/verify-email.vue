<script setup lang="ts">
import { accountErrorKey, type AccountRequestFailure } from '~/composables/useAccountRequests'

// Le lien ne valide rien à l'ouverture : les antivirus et aperçus de messagerie
// ouvrent les liens tout seuls. La validation attend le bouton.
definePageMeta({ layout: 'plain' })
useNoReferrer()

const { t } = useI18n()
const route = useRoute()
const store = useAuthStore()
const { verifyEmail } = useAccountRequests()

const token = computed(() => (typeof route.query.token === 'string' ? route.query.token : ''))

const sending = ref(false)
const verified = ref(false)
const failure = ref<AccountRequestFailure | null>(null)

const alreadyVerified = computed(() => !verified.value && store.user?.emailVerified === true)
const linkInvalid = computed(() => !token.value || failure.value === 'invalidToken')

async function submit() {
  sending.value = true
  failure.value = null
  const result = await verifyEmail(token.value)
  sending.value = false
  if (!result.ok) {
    failure.value = result.reason
    return
  }
  verified.value = true
  // Connecté dans ce navigateur : le bandeau disparaît sans recharger le profil.
  if (store.user) store.user = { ...store.user, emailVerified: true }
}
</script>

<template>
  <AccountPage :title="t('account.verify.title')" :back-to="store.user ? '/dashboard' : '/auth/login'">
    <template v-if="verified || alreadyVerified">
      <AccountNotice tone="success">
        <p>{{ verified ? t('account.verify.success') : t('account.verify.already') }}</p>
      </AccountNotice>
      <UiPatchButton
        variant="primary"
        block
        @click="navigateTo(store.user ? '/dashboard' : '/auth/login')"
      >
        {{ store.user ? t('account.verify.toDashboard') : t('auth.login') }}
      </UiPatchButton>
    </template>

    <template v-else-if="linkInvalid">
      <AccountNotice tone="error">
        <p>{{ t('account.verify.invalid') }}</p>
      </AccountNotice>
      <p>{{ t('account.verify.resendIntro') }}</p>
      <AccountResendVerificationForm :initial-email="store.user?.email" />
    </template>

    <template v-else>
      <p>{{ t('account.verify.intro') }}</p>
      <AccountNotice v-if="failure" tone="error">
        <p>{{ t(accountErrorKey(failure)) }}</p>
      </AccountNotice>
      <UiPatchButton variant="primary" block :loading="sending" @click="submit">
        {{ t('account.verify.submit') }}
      </UiPatchButton>
    </template>
  </AccountPage>
</template>
