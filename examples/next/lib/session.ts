/** Stands in for what your application knows about the signed-in person. */
export function useSession(): {
  loading: boolean;
  user: { id: string; name: string; email: string } | null;
} {
  return { loading: false, user: null };
}
