export interface OAuthUserProfile {
  providerId: string;
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
  // Le fournisseur garantit-il que l'utilisateur controle cet email ?
  // Condition pour lier le profil a un compte existant ou le creer verifie.
  emailVerified: boolean;
}

export interface OAuthProvider {
  exchangeCode(code: string, redirectUri: string): Promise<string>;
  getUserProfile(accessToken: string): Promise<OAuthUserProfile>;
}
