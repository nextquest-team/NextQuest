<script setup lang="ts">
// Section « Supprimer mon compte » du profil et son dialogue de confirmation.
const { t } = useI18n()
const store = useAuthStore()
const { confirmation, submitting, fieldError, formError, usesPassword, reset, submit } =
  useAccountDeletion()

const open = ref(false)

function openDialog() {
  reset()
  open.value = true
}
</script>

<template>
  <section class="delete-section" aria-labelledby="delete-section-title">
    <h2 id="delete-section-title" class="delete-section__title">{{ t('account.deletion.title') }}</h2>
    <p class="delete-section__text">{{ t('account.deletion.summary') }}</p>
    <button type="button" class="delete-section__open" @click="openDialog">
      {{ t('account.deletion.open') }}
    </button>

    <v-dialog v-model="open" max-width="460" :persistent="submitting">
      <div class="delete-dialog" role="document">
        <h2 class="delete-dialog__title">{{ t('account.deletion.dialogTitle') }}</h2>
        <ul class="delete-dialog__list">
          <li>{{ t('account.deletion.consequenceSessions') }}</li>
          <li>{{ t('account.deletion.consequenceProfile') }}</li>
          <li>{{ t('account.deletion.consequenceGrace') }}</li>
        </ul>

        <form class="delete-dialog__form" @submit.prevent="submit">
          <UiPatchInput
            v-model="confirmation"
            :label="usesPassword
              ? t('account.deletion.passwordLabel')
              : t('account.deletion.usernameLabel', { username: store.user?.username ?? '' })"
            :type="usesPassword ? 'password' : 'text'"
            :autocomplete="usesPassword ? 'current-password' : 'off'"
            :error="fieldError ? t(fieldError) : undefined"
          />
          <p v-if="formError" class="delete-dialog__error" role="alert">{{ t(formError) }}</p>

          <div class="delete-dialog__actions">
            <button type="button" class="delete-dialog__cancel" :disabled="submitting" @click="open = false">
              {{ t('profil.cancel') }}
            </button>
            <button type="submit" class="delete-dialog__confirm" :disabled="submitting">
              {{ submitting ? t('account.deletion.submitting') : t('account.deletion.confirm') }}
            </button>
          </div>
        </form>
      </div>
    </v-dialog>
  </section>
</template>

<style scoped>
.delete-section {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding-top: 1rem;
  border-top: 1px solid rgba(var(--nq-brown-rgb), 0.2);
  font-family: var(--nq-font);
  color: var(--nq-brown-dark);
}

.delete-section__title {
  margin: 0;
  font-size: 1.05rem;
  font-variant: small-caps;
}

.delete-section__text {
  margin: 0;
  font-size: 0.95rem;
  line-height: 1.45;
}

.delete-section__open,
.delete-dialog__confirm,
.delete-dialog__cancel {
  min-height: 44px;
  padding: 0 1.1rem;
  border-radius: 8px;
  font-family: var(--nq-font);
  font-size: 1rem;
  cursor: pointer;
  transition: background-color 0.15s, color 0.15s;
}

.delete-section__open {
  align-self: flex-start;
  background: transparent;
  color: var(--nq-red);
  border: 1.5px solid var(--nq-red);
}

.delete-section__open:hover { background: rgba(var(--nq-red-rgb), 0.08); }

.delete-dialog {
  padding: 1.5rem;
  border-radius: 12px;
  background: var(--nq-cream);
  color: var(--nq-brown-dark);
  font-family: var(--nq-font);
}

.delete-dialog__title {
  margin: 0 0 0.75rem;
  font-size: 1.3rem;
  font-variant: small-caps;
}

.delete-dialog__list {
  margin: 0 0 1.25rem;
  padding-left: 1.2rem;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  font-size: 0.98rem;
  line-height: 1.45;
}

.delete-dialog__form {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.delete-dialog__error {
  margin: 0;
  color: var(--nq-red);
  font-size: 0.95rem;
}

.delete-dialog__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.75rem;
}

.delete-dialog__cancel {
  background: transparent;
  color: var(--nq-brown);
  border: 1.5px solid rgba(var(--nq-brown-rgb), 0.45);
}

.delete-dialog__cancel:hover:not(:disabled) { background: rgba(var(--nq-brown-rgb), 0.08); }

.delete-dialog__confirm {
  background: var(--nq-red);
  color: var(--nq-white);
  border: 1.5px solid var(--nq-red);
}

.delete-dialog__confirm:hover:not(:disabled) { background: var(--nq-red-dark); }

.delete-dialog__confirm:disabled,
.delete-dialog__cancel:disabled { opacity: 0.6; cursor: not-allowed; }

.delete-section__open:focus-visible,
.delete-dialog__confirm:focus-visible,
.delete-dialog__cancel:focus-visible {
  outline: 3px solid var(--nq-focus);
  outline-offset: 2px;
}
</style>
