import { AuthError, requireCongregationAdmin } from "@/lib/auth"

// Automated screening spends the platform's research budget, so only platform owners may
// use it. Workspace admins get the same 404 as a missing page.
export async function requireScreeningAdmin(slug: string) {
  const access = await requireCongregationAdmin(slug)
  if (!access.user.isPlatformAdmin) throw new AuthError(404, "Not found")
  return access
}
