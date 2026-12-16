import { notFound } from "next/navigation"

import { AutomatedScreening } from "@/components/admin/automated-screening"
import { requireScreeningAdmin } from "@/lib/screening-access"

export default async function AdminScreeningPage({ params }: { params: { slug: string } }) {
  // The admin layout handles sign-in; screening itself is for platform owners only.
  try {
    await requireScreeningAdmin(params.slug)
  } catch {
    notFound()
  }
  return <AutomatedScreening slug={params.slug} />
}
