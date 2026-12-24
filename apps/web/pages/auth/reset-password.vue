<script setup lang="ts">
import { accountErrorKey, type AccountRequestFailure } from '~/composables/useAccountRequests'

// Pas de middleware guest : le lien peut s'ouvrir dans un navigateur déjà connecté.
definePageMeta({ layout: 'plain' })
useNoReferrer()

const { t } = useI18n()
const route = useRoute()
const store = useAuthStore()
const { resetPassword } = useAccountRequests()

const token = computed(() => (typeof route.query.token === 'string' ? route.query.token : ''))

const password = ref('')
const passwordConfirm = ref('')
const form = ref<{ validate: () => Promise<{ valid: boolean }> } | null>(null)
const sending = ref(false)
const done = ref(false)
const failure = ref<AccountRequestFailure | null>(null)

// Lien sans jeton (tronqué par le client mail) : inutile d'afficher le formulaire.
const linkInvalid = computed(() => !token.value || failure.value === 'invalidToken')

const passwordRules = [
  (v: string) => !!v || t('auth.validation.passwordRequired'),
  (v: string) => v.length >= 8 || t('auth.validation.passwordMin'),
  (v: string) => v.length <= 128 || t('auth.validation.passwordMax'),
]
const passwordConfirmRules = [
  (v: string) => !!v || t('auth.validation.confirmRequired'),
  (v: string) => v === password.value || t('auth.validation.passwordMismatch'),
]

async function submit() {
  const { valid } = await form.value!.validate()
  if (!valid) return
  sending.value = true
  failure.value = null
  const result = await resetPassword(token.value, password.value)
  sending.value = false
  if (!result.ok) {
    failure.value = result.reason
    return
  }
  // L'API a fermé toutes les sessions, celle de ce navigateur comprise.
  store.clearAuth()
  done.value = true
}
</script>

<template>
  <AccountPage :title="t('account.reset.title')">
    <template v-if="done">
      <AccountNotice tone="success">
        <p>{{ t('account.reset.success') }}</p>
        <p>{{ t('account.reset.successLinks') }}</p>
      </AccountNotice>
      <UiPatchButton variant="primary" block @click="navigateTo('/auth/login')">
        {{ t('auth.login') }}
      </UiPatchButton>
    </template>

    <template v-else-if="linkInvalid">
      <AccountNotice tone="error">
        <p>{{ t('account.reset.invalid') }}</p>
      </AccountNotice>
      <NuxtLink to="/auth/forgot-password" class="account-link">
        {{ t('account.reset.requestNew') }}
      </NuxtLink>
    </template>

    <template v-else>
      <p>{{ t('account.reset.intro') }}</p>
      <v-form ref="form" class="reset-form" @submit.prevent="submit">
        <UiPatchInput
          v-model="password"
          :label="t('account.reset.newPassword')"
          type="password"
          autocomplete="new-password"
          :rules="passwordRules"
        />
        <UiPatchInput
          v-model="passwordConfirm"
          :label="t('auth.fields.passwordConfirm')"
          type="password"
          autocomplete="new-password"
          :rules="passwordConfirmRules"
        />
        <AccountNotice v-if="failure" tone="error">
          <p>{{ t(accountErrorKey(failure)) }}</p>
        </AccountNotice>
        <UiPatchButton variant="primary" type="submit" block :loading="sending">
          {{ t('account.reset.submit') }}
        </UiPatchButton>
      </v-form>
    </template>
  </AccountPage>
</template>

<style scoped>
.reset-form {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}
</style>
