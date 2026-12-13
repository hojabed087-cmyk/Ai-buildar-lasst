import { getApp, getApps, initializeApp } from 'firebase/app'
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  setPersistence,
  browserLocalPersistence,
  indexedDBLocalPersistence,
  onAuthStateChanged,
  signOut,
  type User,
} from 'firebase/auth'

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY ?? 'AIzaSyA_mU7PFVofpJojK41Y_rnSugUsKPz-UdA',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ?? 'ai-builde.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID ?? 'ai-builde',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET ?? 'ai-builde.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID ?? '936706575369',
  appId: import.meta.env.VITE_FIREBASE_APP_ID ?? '1:936706575369:web:c1a1ca2c2d10be4f6a7cd8',
}

const app = getApps().length ? getApp() : initializeApp(firebaseConfig)
export const firebaseAuth = getAuth(app)
export const googleProvider = new GoogleAuthProvider()
googleProvider.setCustomParameters({ prompt: 'select_account' })

// Keep the Firebase user across browser restarts and Android WebView reloads.
// IndexedDB is preferred where available; local persistence is the fallback for
// WebViews that disable IndexedDB. Awaiting this promise prevents auth races.
const firebasePersistenceReady = setPersistence(firebaseAuth, indexedDBLocalPersistence)
  .catch(() => setPersistence(firebaseAuth, browserLocalPersistence))

export function firebaseErrorMessage(error: unknown): string {
  const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : ''
  switch (code) {
    case 'auth/popup-closed-by-user': return 'Google sign-in was cancelled.'
    case 'auth/popup-blocked': return 'Your browser blocked the sign-in popup. Try again.'
    case 'auth/operation-not-allowed': return 'This sign-in method is not enabled in Firebase yet.'
    case 'auth/invalid-credential': return 'The email or password is incorrect.'
    case 'auth/email-already-in-use': return 'An account already exists with this email.'
    case 'auth/weak-password': return 'Password must be at least 6 characters.'
    default: return error instanceof Error ? error.message : 'Firebase sign-in failed.'
  }
}

export async function signInWithGoogle(): Promise<User> {
  await firebasePersistenceReady
  // Popup works well on desktop. Android WebView and restrictive browsers use redirect.
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  if (isMobile) {
    await signInWithRedirect(firebaseAuth, googleProvider)
    throw new Error('Sign-in redirect started')
  }
  return (await signInWithPopup(firebaseAuth, googleProvider)).user
}

export async function completeGoogleRedirect(): Promise<User | null> {
  await firebasePersistenceReady
  return (await getRedirectResult(firebaseAuth))?.user ?? null
}

export async function signInWithEmail(email: string, password: string): Promise<User> {
  return (await signInWithEmailAndPassword(firebaseAuth, email, password)).user
}

export async function createFirebaseAccount(email: string, password: string): Promise<User> {
  return (await createUserWithEmailAndPassword(firebaseAuth, email, password)).user
}

export async function firebaseIdToken(): Promise<string | null> {
  await firebasePersistenceReady
  return firebaseAuth.currentUser ? firebaseAuth.currentUser.getIdToken() : null
}

export { onAuthStateChanged, signOut }
