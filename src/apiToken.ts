import { safeSetItem } from './safeStorage'

/**
 * Jeton d'accès au serveur Podmix, saisi par l'utilisateur dans les
 * réglages et gardé uniquement en local. Vide = aucun en-tête envoyé, ce
 * qui garde l'app utilisable contre un backend sans authentification
 * (bascule douce). Jamais codé en dur, jamais loggé, jamais mis dans une URL.
 */

export const API_TOKEN_KEY = 'podmix-api-token'

export function getApiToken(): string {
  try {
    return localStorage.getItem(API_TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

export function setApiToken(value: string): string {
  const token = value.trim()
  if (!token) {
    localStorage.removeItem(API_TOKEN_KEY)
    return ''
  }
  if (!safeSetItem(API_TOKEN_KEY, token)) {
    throw new Error('Stockage interne plein : le jeton du serveur n’est pas enregistré.')
  }
  return token
}
