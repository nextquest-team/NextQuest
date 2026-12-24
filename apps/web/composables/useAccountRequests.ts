// Appels publics du cycle de vie du compte : validation d'adresse, renvoi du lien,
// mot de passe oublié, réinitialisation. Aucun n'exige de session : un lien reçu
// par email s'ouvre souvent déconnecté, sur un autre appareil.

export type AccountRequestFailure = 'invalidToken' | 'rateLimited' | 'network' | 'unknown'

export type AccountRequestResult =
  | { ok: true }
  | { ok: false; reason: AccountRequestFailure }

interface FetchErrorLike {
  status?: number
  statusCode?: number
  response?: { status?: number }
  data?: unknown
}

// Lit le statut HTTP et le corps d'une erreur de $fetch sans dépendre de sa forme
// exacte (ofetch pose status, Nuxt statusCode, certaines versions response.status).
export function readFetchError(err: unknown): { status: number | undefined; data: Record<string, unknown> } {
  const e = (err ?? {}) as FetchErrorLike
  const data = e.data !== null && typeof e.data === 'object' ? (e.data as Record<string, unknown>) : {}
  return { status: e.status ?? e.statusCode ?? e.response?.status, data }
}

// Un échec sans statut HTTP vient du réseau (serveur injoignable, CORS, coupure).
// Tout 400 de ces routes veut dire « lien inutilisable » : jeton inconnu, expiré,
// déjà servi, ou malformé (un lien tronqué par le client mail échoue à la
// validation Zod avant d'atteindre le service). Le mot de passe est validé côté
// client avec les mêmes bornes, donc un 400 de validation ne vient pas de lui.
export function classifyAccountError(err: unknown): AccountRequestFailure {
  const { status } = readFetchError(err)
  if (status === undefined) return 'network'
  if (status === 429) return 'rateLimited'
  if (status === 400) return 'invalidToken'
  return 'unknown'
}

export function useAccountRequests() {
  const config = useRuntimeConfig()
  const apiBase = config.public.apiBase

  async function post(path: string, body: Record<string, string>): Promise<AccountRequestResult> {
    try {
      await $fetch(`${apiBase}/api/auth/${path}`, { method: 'POST', body })
      return { ok: true }
    } catch (err) {
      return { ok: false, reason: classifyAccountError(err) }
    }
  }

  return {
    verifyEmail: (token: string) => post('verify-email', { token }),
    resendVerification: (email: string) => post('verify-email/resend', { email }),
    requestPasswordReset: (email: string) => post('forgot-password', { email }),
    resetPassword: (token: string, password: string) => post('reset-password', { token, password }),
  }
}

// Clé i18n du message d'un échec, commune aux écrans de compte.
export function accountErrorKey(reason: AccountRequestFailure): string {
  if (reason === 'rateLimited') return 'account.errors.rateLimited'
  if (reason === 'network') return 'account.errors.network'
  return 'account.errors.unknown'
}
