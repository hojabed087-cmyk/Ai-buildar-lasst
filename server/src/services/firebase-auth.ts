const FIREBASE_API_KEY = process.env.FIREBASE_WEB_API_KEY ?? 'AIzaSyA_mU7PFVofpJojK41Y_rnSugUsKPz-UdA'
const LOOKUP_URL = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup'

export interface FirebaseIdentity {
  localId: string
  email: string
  emailVerified: boolean
  displayName?: string
  photoUrl?: string
}

/**
 * Validates a Firebase ID token by asking Google's Identity Toolkit to look it up.
 * This avoids putting a Firebase service-account private key in Render or GitHub.
 */
export async function verifyFirebaseIdToken(idToken: string): Promise<FirebaseIdentity> {
  const response = await fetch(`${LOOKUP_URL}?key=${encodeURIComponent(FIREBASE_API_KEY)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ idToken }),
  })
  const payload = await response.json().catch(() => ({})) as {
    users?: Array<{ localId?: string; email?: string; emailVerified?: boolean; displayName?: string; photoUrl?: string }>
    error?: { message?: string }
  }
  const user = payload.users?.[0]
  if (!response.ok || !user?.localId || !user.email) {
    throw new Error(payload.error?.message ?? 'Firebase token verification failed.')
  }
  return {
    localId: user.localId,
    email: user.email,
    emailVerified: user.emailVerified === true,
    ...(user.displayName ? { displayName: user.displayName } : {}),
    ...(user.photoUrl ? { photoUrl: user.photoUrl } : {}),
  }
}
