import { reactive } from 'vue'
import { api, type GatewayState } from './api'

// What the dashboard knows about the gateway and the person before any page loads.
// No secret is kept here: the session itself is an HttpOnly cookie the browser holds.

export const session = reactive<{ state: GatewayState | null }>({ state: null })

/** Reads /state again. Call it after setup, sign-in, and sign-out. */
export async function refreshState(): Promise<GatewayState> {
  const state = await api<GatewayState>('/state', { handle401: true })
  session.state = state
  return state
}

/** The cached state, read once. */
export async function currentState(): Promise<GatewayState> {
  return session.state ?? refreshState()
}

/** Ends the session on the server and forgets the person here. */
export async function signOut(): Promise<void> {
  await api('/signout', { method: 'POST', handle401: true })
  await refreshState()
}
