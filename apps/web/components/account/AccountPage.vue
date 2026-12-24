<script setup lang="ts">
// Cadre commun des écrans de compte ouverts depuis un email (validation,
// réinitialisation, mot de passe oublié) : une colonne étroite, un retour, un titre.
defineProps<{
  title: string
  backTo?: string
}>()
</script>

<template>
  <div class="account-page">
    <div class="account-page__column">
      <UiPageHeader :to="backTo ?? '/auth/login'" />
      <h1 class="account-page__title">{{ title }}</h1>
      <slot />
    </div>
  </div>
</template>

<style scoped>
.account-page {
  min-height: 100dvh;
  display: flex;
  justify-content: center;
  padding: 1.5rem;
  font-family: var(--nq-font);
  color: var(--nq-brown-dark);
}

.account-page__column {
  width: 100%;
  max-width: 420px;
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}

.account-page__title {
  font-size: 1.6rem;
  font-variant: small-caps;
  line-height: 1.2;
  margin: 0;
  overflow-wrap: break-word;
}

/* Paragraphes et actions posés par les pages dans le slot */
.account-page__column :deep(p) {
  margin: 0;
  font-size: 1rem;
  line-height: 1.5;
}

.account-page__column :deep(.account-link) {
  align-self: flex-start;
  padding: 0.6rem 0;
  color: var(--nq-red);
  font-variant: small-caps;
  font-size: 1rem;
  letter-spacing: 0.04em;
  text-decoration: underline;
  text-underline-offset: 3px;
}

.account-page__column :deep(.account-link:hover) {
  color: var(--nq-red-dark);
}
</style>
