<script setup lang="ts">
import { accountErrorKey, type AccountRequestFailure } from '~/composables/useAccountRequests'

// Rappel affiché tant que l'adresse du compte n'est pas prouvée. Rien n'est
// mémorisé : masqué, il revient au prochain chargement.
const RESEND_COOLDOWN_S = 60

const { t } = useI18n()
const store = useAuthStore()
const { resendVerification } = useAccountRequests()

const hidden = ref(false)
const sending = ref(false)
const sent = ref(false)
const failure = ref<AccountRequestFailure | null>(null)
const cooldown = ref(0)
let timer: ReturnType<typeof setInterval> | null = null

const visible = computed(() => !hidden.value && !!store.user && !store.user.emailVerified)

function startCooldown() {
  cooldown.value = RESEND_COOLDOWN_S
  timer = setInterval(() => {
    cooldown.value -= 1
    if (cooldown.value <= 0 && timer) {
      clearInterval(timer)
      timer = null
    }
  }, 1000)
}

async function resend() {
  const email = store.user?.email
  if (!email || cooldown.value > 0) return
  sending.value = true
  failure.value = null
  const result = await resendVerification(email)
  sending.value = false
  if (result.ok) {
    sent.value = true
    startCooldown()
  } else {
    failure.value = result.reason
  }
}

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <div v-if="visible" class="verify-banner" role="status">
    <v-icon icon="mdi-email-alert-outline" size="22" class="verify-banner__icon" aria-hidden="true" />
    <div class="verify-banner__text">
      <p>{{ t('account.banner.text') }}</p>
      <p v-if="sent">{{ t('account.banner.sent', { email: store.user?.email }) }}</p>
      <p v-if="failure" class="verify-banner__error">{{ t(accountErrorKey(failure)) }}</p>
    </div>
    <div class="verify-banner__actions">
      <button
        type="button"
        class="verify-banner__resend"
        :disabled="sending || cooldown > 0"
        @click="resend"
      >
        {{ cooldown > 0 ? t('account.banner.wait', { s: cooldown }) : t('account.banner.resend') }}
      </button>
      <button
        type="button"
        class="verify-banner__close"
        :aria-label="t('account.banner.hide')"
        @click="hidden = true"
      >
        <v-icon icon="mdi-close" size="20" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.verify-banner {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem 0.85rem;
  padding: 0.75rem 1rem;
  background: var(--nq-warning-bg);
  color: var(--nq-warning-text);
  border-bottom: 1.5px solid rgba(var(--nq-brown-rgb), 0.25);
  font-family: var(--nq-font);
  font-size: 0.95rem;
  line-height: 1.4;
}

.verify-banner__icon { flex-shrink: 0; }

.verify-banner__text {
  flex: 1 1 16rem;
  min-width: 0;
}

.verify-banner__text p { margin: 0; }
.verify-banner__error { color: var(--nq-red); }

.verify-banner__actions {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  margin-left: auto;
}

.verify-banner__resend {
  min-height: 44px;
  padding: 0 1rem;
  border-radius: 8px;
  border: 1.5px solid var(--nq-brown);
  background: transparent;
  color: var(--nq-brown-dark);
  font-family: var(--nq-font);
  font-size: 0.95rem;
  cursor: pointer;
  transition: background-color 0.15s;
}

.verify-banner__resend:hover:not(:disabled) { background: rgba(var(--nq-brown-rgb), 0.1); }
.verify-banner__resend:disabled { opacity: 0.65; cursor: not-allowed; }

.verify-banner__close {
  width: 44px;
  height: 44px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--nq-brown-dark);
  cursor: pointer;
}

.verify-banner__close:hover { background: rgba(var(--nq-brown-rgb), 0.1); }

.verify-banner__resend:focus-visible,
.verify-banner__close:focus-visible {
  outline: 3px solid var(--nq-focus);
  outline-offset: 2px;
}
</style>
