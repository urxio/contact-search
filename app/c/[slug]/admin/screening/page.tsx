import { AutomatedScreening } from "@/components/admin/automated-screening"

export default function AdminScreeningPage({ params }: { params: { slug: string } }) {
  // The enclosing admin layout enforces server-side administrator access.
  return <AutomatedScreening slug={params.slug} />
}
