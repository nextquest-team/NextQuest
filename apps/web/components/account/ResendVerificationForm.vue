<script setup lang="ts">
import { accountErrorKey, type AccountRequestFailure } from '~/composables/useAccountRequests'

// Demande d'un nouveau lien de validation depuis un lien expiré. Publique : le
// lien s'ouvre souvent déconnecté ; connecté, l'adresse du compte est préremplie.
const props = defineProps<{ initialEmail?: string }>()

const { t } = useI18n()
const { resendVerification } = useAccountRequests()

const email = ref(props.initialEmail ?? '')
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
  const result = await resendVerification(email.value.trim())
  sending.value = false
  if (result.ok) sent.value = true
  else failure.value = result.reason
}
</script>

<template>
  <AccountNotice v-if="sent" tone="success">
    <p>{{ t('account.resend.sent') }}</p>
  </AccountNotice>
  <v-form v-else ref="form" class="resend-form" @submit.prevent="submit">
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
      {{ t('account.resend.submit') }}
    </UiPatchButton>
  </v-form>
</template>

<style scoped>
.resend-form {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}
</style>
