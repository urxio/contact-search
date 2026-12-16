import { NextRequest, NextResponse } from "next/server"
import { auditEvent, requirePlatformAdmin, validateMutationOrigin } from "@/lib/auth"
import { applyDictionaryChanges, normalizeDictionaryNames } from "@/lib/dictionary"
import { dismissDictionarySuggestions, listDictionarySuggestions } from "@/lib/dictionary-suggestions"
import { apiError, assertMultiTenantEnabled } from "../../../c/_shared"

export const dynamic = "force-dynamic"

export async function GET() {
  try {
    assertMultiTenantEnabled()
    await requirePlatformAdmin()
    return NextResponse.json({ suggestions: await listDictionarySuggestions() }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) { return apiError(error) }
}

// Nothing is added automatically: a platform owner adds or dismisses each suggestion.
export async function POST(req: NextRequest) {
  try {
    assertMultiTenantEnabled()
    validateMutationOrigin(req)
    const user = await requirePlatformAdmin()
    const body = await req.json()
    const action = body.action === "add" ? "add" : body.action === "dismiss" ? "dismiss" : null
    const names = normalizeDictionaryNames(Array.isArray(body.names) ? body.names : [])
    if (!action || !names.length || names.length > 200) {
      return NextResponse.json({ error: "Choose add or dismiss and up to 200 suggested surnames." }, { status: 400 })
    }
    const applied = action === "add" ? await applyDictionaryChanges("add", names, user.id) : await dismissDictionarySuggestions(names, user.id)
    if (applied.length) await auditEvent({ actorUserId: user.id, action: action === "add" ? "dictionary.add" : "dictionary.suggestion_dismissed",
      targetType: "dictionary", metadata: { names: applied, source: "research_suggestion" } })
    return NextResponse.json({ success: true, applied })
  } catch (error) { return apiError(error) }
}
