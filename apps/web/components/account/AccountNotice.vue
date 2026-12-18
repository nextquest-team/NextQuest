<script setup lang="ts">
// Message d'état d'un écran de compte. Les erreurs sont annoncées tout de suite
// (role="alert"), les confirmations poliment (role="status").
const props = defineProps<{
  tone: 'success' | 'error' | 'info'
}>()

const icon = computed(() => {
  if (props.tone === 'success') return 'mdi-check-circle-outline'
  if (props.tone === 'error') return 'mdi-alert-circle-outline'
  return 'mdi-information-outline'
})
</script>

<template>
  <div
    class="account-notice"
    :class="`account-notice--${tone}`"
    :role="tone === 'error' ? 'alert' : 'status'"
  >
    <v-icon :icon="icon" size="20" class="account-notice__icon" aria-hidden="true" />
    <div class="account-notice__body"><slot /></div>
  </div>
</template>

<style scoped>
.account-notice {
  display: flex;
  align-items: flex-start;
  gap: 0.6rem;
  padding: 0.85rem 1rem;
  border-radius: 8px;
  border: 1.5px solid currentColor;
  font-family: var(--nq-font);
  font-size: 1rem;
  line-height: 1.45;
}

.account-notice__icon { margin-top: 1px; flex-shrink: 0; }
.account-notice__body { min-width: 0; overflow-wrap: break-word; }
.account-notice__body :deep(p) { margin: 0; }
.account-notice__body :deep(p + p) { margin-top: 0.4rem; }

.account-notice--success { background: var(--nq-success-bg); color: var(--nq-success-text); }
.account-notice--error { background: rgba(var(--nq-red-rgb), 0.08); color: var(--nq-red); }
.account-notice--info { background: var(--nq-warning-bg); color: var(--nq-warning-text); }
</style>
