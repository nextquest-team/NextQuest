// Pages qui portent un jeton dans l'URL (lien reçu par email, retour OAuth) :
// le jeton ne doit jamais partir dans l'en-tête Referer d'une ressource tierce.
// L'en-tête HTTP est posé par routeRules (nuxt.config) au premier chargement ;
// cette balise couvre l'arrivée par navigation côté client.
export function useNoReferrer() {
  useHead({ meta: [{ name: 'referrer', content: 'no-referrer' }] })
}
