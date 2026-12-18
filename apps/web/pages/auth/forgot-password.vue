<script setup lang="ts">
import { accountErrorKey, type AccountRequestFailure } from '~/composables/useAccountRequests'

definePageMeta({ middleware: 'guest', layout: 'plain' })
useNoReferrer()

const { t } = useI18n()
const { requestPasswordReset } = useAccountRequests()

const email = ref('')
const form = ref<{ validate: () => Promise<{ valid: boolean }> } | null>(null)
const sending = ref(false)
const sent = ref(false)
const failure = ref<AccountRequestFailure | null>(null)

const emailRules = [
  (v: string) => !!v || t('auth.validation.emailRequired'),
  (v: string) => /.+@.+\..+/.test(v) || t('auth.validation.emailInvalid'),
]

async function submit() {
  const { valid } = await form.value!.validate()
  if (!valid) return
  sending.value = true
  failure.value = null
  const result = await requestPasswordReset(email.value.trim())
  sending.value = false
  // La réponse est la même que l'adresse ait un compte ou non : rien à distinguer ici.
  if (result.ok) sent.value = true
  else failure.value = result.reason
}
</script>

<template>
  <AccountPage :title="t('auth.forgotPassword')">
    <template v-if="sent">
      <AccountNotice tone="success">
        <p>{{ t('account.forgot.sent') }}</p>
        <p>{{ t('account.forgot.sentHint') }}</p>
      </AccountNotice>
      <NuxtLink to="/auth/login" class="account-link">{{ t('account.backToLogin') }}</NuxtLink>
    </template>

    <template v-else>
      <p>{{ t('account.forgot.intro') }}</p>
      <v-form ref="form" class="forgot-form" @submit.prevent="submit">
        <UiPatchInput
          v-model="email"
          :label="t('auth.fields.email')"
          type="email"
          autocomplete="email"
          :placeholder="t('auth.fields.emailPlaceholder')"
          :rules="emailRules"
        />
        <AccountNotice v-if="failure" tone="error">
          <p>{{ t(accountErrorKey(failure)) }}</p>
        </AccountNotice>
        <UiPatchButton variant="primary" type="submit" block :loading="sending">
          {{ t('account.forgot.submit') }}
        </UiPatchButton>
      </v-form>
    </template>
  </AccountPage>
</template>

<style scoped>
.forgot-form {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}
</style>
