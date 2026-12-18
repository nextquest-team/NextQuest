<script setup lang="ts">
// Affiché quand on se connecte à un compte en grâce de suppression : la date de
// purge et le bouton qui annule la suppression.
const props = defineProps<{
  purgeAfter: string | null
  error: string | null
  loading: boolean
}>()

defineEmits<{ restore: [] }>()

const { t, locale } = useI18n()

const purgeDate = computed(() =>
  props.purgeAfter
    ? new Date(props.purgeAfter).toLocaleDateString(locale.value, { day: 'numeric', month: 'long', year: 'numeric' })
    : null,
)
</script>

<template>
  <section class="pending-panel" aria-labelledby="pending-panel-title" role="alert">
    <h2 id="pending-panel-title" class="pending-panel__title">{{ t('account.pending.title') }}</h2>
    <p>
      {{ purgeDate ? t('account.pending.text', { date: purgeDate }) : t('account.pending.textNoDate') }}
    </p>
    <p>{{ t('account.pending.hint') }}</p>
    <p v-if="error" class="pending-panel__error">{{ error }}</p>
    <UiPatchButton variant="primary" block :loading="loading" @click="$emit('restore')">
      {{ t('account.pending.restore') }}
    </UiPatchButton>
  </section>
</template>

<style scoped>
.pending-panel {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 1rem 1.1rem 0.5rem;
  border: 1.5px solid var(--nq-warning-text);
  border-radius: 8px;
  background: var(--nq-warning-bg);
  color: var(--nq-warning-text);
  font-family: var(--nq-font);
}

.pending-panel__title {
  margin: 0;
  font-size: 1.15rem;
  font-variant: small-caps;
  color: var(--nq-brown-dark);
}

.pending-panel p {
  margin: 0;
  font-size: 1rem;
  line-height: 1.45;
}

.pending-panel__error { color: var(--nq-red); }
</style>
