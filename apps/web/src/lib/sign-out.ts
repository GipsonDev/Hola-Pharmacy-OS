import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { auth } from './api.ts'

/** Ends the session, forgets everything cached for this person, and returns to sign-in. */
export function useSignOut() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  return async () => {
    try {
      await auth.signOut()
    } finally {
      queryClient.clear()
      await navigate({ to: '/sign-in', replace: true })
    }
  }
}
