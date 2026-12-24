// @vitest-environment nuxt
import { describe, it, expect } from 'vitest'
import { classifyAccountError } from '~/composables/useAccountRequests'

// La page affiche un message différent selon la raison : un lien mort propose un
// nouveau lien, une coupure réseau propose de réessayer. Une raison mal classée
// enverrait l'utilisateur dans la mauvaise impasse.
describe('classifyAccountError', () => {
  it.each([
    ['erreur sans statut (serveur injoignable)', new TypeError('fetch failed'), 'network'],
    ['erreur nulle', null, 'network'],
    ['429 (ofetch : status)', { status: 429 }, 'rateLimited'],
    ['400 (Nuxt : statusCode)', { statusCode: 400 }, 'invalidToken'],
    ['400 (réponse seule)', { response: { status: 400 } }, 'invalidToken'],
    ['500', { status: 500 }, 'unknown'],
    ['401', { status: 401 }, 'unknown'],
  ])('%s -> %s', (_cas, err, attendu) => {
    expect(classifyAccountError(err)).toBe(attendu)
  })
})
