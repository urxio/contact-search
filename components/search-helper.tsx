"use client"

import React from "react"
import { useEffect, useState, useCallback, useMemo, useRef } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  LayoutGrid, LayoutList, RefreshCw, FileJson, FileSpreadsheet,
  Import, Plus, Send, UserCircle, ShieldCheck, BookOpen, Clock,
  CheckCircle2, XCircle, CircleSlash, MapPin,
} from "lucide-react"
import { ThemeSwitcher } from "@/components/theme-switcher"
import { useWorkspaceRuntime } from "@/components/workspace/workspace-context"
import { Badge } from "@/components/ui/badge"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { MoreHorizontal } from "lucide-react"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { createContact as persistContact } from "@/actions/contact-actions"
import { toast } from "sonner"
import { ForebearsNotice, type ForebearsNoticeState } from "@/components/home/ForebearsNotice"
import { FloatingProgress } from "@/components/ui/floating-progress"
import { loadDictionaryIfNeeded, isPotentiallyFrench } from "@/utils/french-name-detection"
import { changeDictionary, MAX_QUICK_DICTIONARY_NAMES, surnamesToAdd, surnamesToRemove } from "@/lib/dictionary-client"
// Home sub-components
import { ImportBar } from "@/components/home/ImportBar"
import { ClaimableExcels } from "@/components/home/ClaimableExcels"
import { PackageDialogs, type PackageRow, type PendingPackageUpload } from "@/components/home/PackageDialogs"
import { ExcelColumnsError, readContactsExcel } from "@/lib/contacts-excel"
import { TerritoryNotes } from "@/components/home/TerritoryNotes"
import { StatsBar } from "@/components/home/StatsBar"
import { BatchActionBar } from "@/components/home/BatchActionBar"
import { ContactTable } from "@/components/home/ContactTable"
import { ContactGrid } from "@/components/home/ContactGrid"
import { OriginBottomBar } from "@/components/home/OriginBottomBar"
import { ScreeningTabs, type ScreeningFilter } from "@/components/home/ScreeningView"
import type { EnhancedContact, BaseContact } from "@/types/contact"
import { useSearchActivity } from "@/hooks/use-search-activity"
import { forebearsSurnameUrl, normalizeSurname } from "@/lib/surname-countries"
import type { SurnameOriginEntry } from "@/lib/surname-origins"

// Add a useRef for the file input at the top of the component with the other state variables

// EnhancedContact and BaseContact are imported from @/types/contact

// Add this debug function at the top of the file, right after the interfaces
const debugObject = (obj: any, label: string) => {
  console.log(`--- DEBUG ${label} ---`)
  for (const key in obj) {
    console.log(`${key}: ${obj[key]}`)
  }
  console.log(`--- END DEBUG ${label} ---`)
}

// Add this utility function after the debugObject function
const parseAddress = (address: string) => {
  // Default values
  let houseNumber = ""
  let direction = ""
  let streetName = ""
  let aptNum = ""

  // Try to extract components
  if (address) {
    // Extract apartment number if present
    const aptMatch = address.match(/(?:apt|unit|#|suite)\s*([a-z0-9-]+)/i)
    if (aptMatch) {
      aptNum = aptMatch[1]
      // Remove apt from the address for further processing
      address = address.replace(aptMatch[0], "").trim()
    }

    // Extract house number, direction, and street name
    // Pattern: house number + optional direction + street name
    const addressMatch = address.match(/^(\d+)\s+(?:(N|S|E|W|NE|NW|SE|SW)\s+)?(.+?)$/i)

    if (addressMatch) {
      houseNumber = addressMatch[1] || ""
      direction = addressMatch[2] || ""
      streetName = addressMatch[3] || ""
    } else {
      // If the pattern doesn't match, just use the whole address as street name
      streetName = address
    }
  }

  return { houseNumber, direction, streetName, aptNum }
}

// Define view types
type ViewType = "list" | "grid"

type SearchHelperProps = {
  workspaceSlug?: string
  authenticatedUserId?: number
  authenticatedDisplayName?: string
  embedded?: boolean
}

type DraftStatus = "loading" | "saving" | "saved" | "offline" | "conflict"
type DraftSaveSnapshot = {
  contacts: EnhancedContact[]
  globalNotes: string
  territoryZipcode: string
  territoryPageRange: string
  lastVerifiedId: string | null
  packageId: number | null
  packageAssignmentRevision: number | null
}

function getOrCreateDraftSessionId(key: string) {
  try {
    const stored = sessionStorage.getItem(key)
    if (stored && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(stored)) return stored
    const id = crypto.randomUUID()
    sessionStorage.setItem(key, id)
    return id
  } catch {
    return crypto.randomUUID()
  }
}

export default function SearchHelper({
  workspaceSlug,
  authenticatedUserId,
  authenticatedDisplayName,
  embedded = false,
}: SearchHelperProps = {}) {
  const workspace = useWorkspaceRuntime()
  workspaceSlug = workspaceSlug ?? workspace?.slug
  authenticatedUserId = authenticatedUserId ?? workspace?.authenticatedUserId
  authenticatedDisplayName = authenticatedDisplayName ?? workspace?.authenticatedDisplayName
  embedded = embedded || workspace?.embedded === true
  useSearchActivity(workspaceSlug)
  const [contacts, setContacts] = useState<EnhancedContact[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fileUploaded, setFileUploaded] = useState(false)
  const [pendingPackageUpload, setPendingPackageUpload] = useState<PendingPackageUpload | null>(null)
  // Set by Admin > ZIP coverage links (?uploadZip=…&uploadPages=…) and applied to the next upload.
  const [uploadPreset, setUploadPreset] = useState<{ zipcode: string; pageStart: number; pageEnd: number } | null>(null)
  const uploadPresetRef = useRef(uploadPreset)
  uploadPresetRef.current = uploadPreset
  const [packageBrowserOpen, setPackageBrowserOpen] = useState(false)
  const [packageOpenRequest, setPackageOpenRequest] = useState<{ row: PackageRow } | null>(null)
  const [preferredPackageId, setPreferredPackageId] = useState<number | null>(null)
  const [activePackages, setActivePackages] = useState<Array<{ id: number; name: string; state: "assigned" | "in_progress"; isMine: boolean }>>([])
  const [dismissedPackageNotifications, setDismissedPackageNotifications] = useState<Set<number>>(new Set())
  const [instructionNotifications, setInstructionNotifications] = useState<Array<{ id: number; revision: number; title: string }>>([])
  const [adminInstructionNotifications, setAdminInstructionNotifications] = useState<Array<{ id: number; revision: number; title: string }>>([])
  const [dismissedInstructionNotifications, setDismissedInstructionNotifications] = useState<Set<string>>(new Set())
  const [packageAssignmentLocked, setPackageAssignmentLocked] = useState(false)
  const [globalNotes, setGlobalNotes] = useState("")
  const [territoryZipcode, setTerritoryZipcode] = useState("")
  const [territoryPageRange, setTerritoryPageRange] = useState("")
  const [configuredTerritoryZipcodes, setConfiguredTerritoryZipcodes] = useState<Set<string> | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [originLookup, setOriginLookup] = useState<{
    surname: string; contactId: string; contactName: string
    entry: SurnameOriginEntry | null; loading: boolean; error: string | null
    progress: string | null; forebearsTab: "opened" | "blocked" | null
  } | null>(null)
  const originLookupRequest = useRef(0)

  useEffect(() => {
    if (!originLookup) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { originLookupRequest.current += 1; setOriginLookup(null) }
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [originLookup])

  // Add new state variables for efficiency features
  const [selectedContacts, setSelectedContacts] = useState<string[]>([])
  const [showUpdateNeeded, setShowUpdateNeeded] = useState(false)
  const [viewType, setViewType] = useState<ViewType>("list")
  const [colorByArea, setColorByArea] = useState(false)
  const [areaByZipcode, setAreaByZipcode] = useState<Map<string, string>>(new Map())
  const [areaOrder, setAreaOrder] = useState<string[]>([])

  // Add this new state variable with the other state variables
  const [lastVerifiedId, setLastVerifiedId] = useState<string | null>(null)
  const [isDetecting, setIsDetecting] = useState(false)
  const [showOverviewPrompt, setShowOverviewPrompt] = useState(false)

  // Add a keyboard shortcuts help dialog
  // Add this state variable with the other state variables

  // Add-contact dialog state
  const [isAddContactOpen, setIsAddContactOpen] = useState(false)
  const [newContactForm, setNewContactForm] = useState<Partial<BaseContact & { notes?: string }>>({
    firstName: "",
    lastName: "",
    address: "",
    city: "",
    zipcode: "",
    phone: "",
    fullName: "",
    notes: "",
  })

  // Export state dialog
  const [isExportStateDialogOpen, setIsExportStateDialogOpen] = useState(false)
  const [exportStateValue, setExportStateValue] = useState("")

  // User ID — entered by the user via a login dialog, persisted in localStorage
  const [userId, setUserId] = useState<string | null>(null)
  const [isSendingReview, setIsSendingReview] = useState(false)
  const [isUserIdDialogOpen, setIsUserIdDialogOpen] = useState(false)
  const [userIdInput, setUserIdInput] = useState("")
  const [isPostExportDialogOpen, setIsPostExportDialogOpen] = useState(false)
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false)
  const [isNewSessionConfirmOpen, setIsNewSessionConfirmOpen] = useState(false)
  const [draftRevision, setDraftRevision] = useState(0)
  const [draftStatus, setDraftStatus] = useState<DraftStatus>(workspaceSlug ? "loading" : "saved")
  const [serverDraft, setServerDraft] = useState<any>(null)
  const [draftSessionId, setDraftSessionId] = useState<string | null>(null)
  const [draftSessionLoading, setDraftSessionLoading] = useState(true)
  const [draftEditBlocked, setDraftEditBlocked] = useState(false)
  const [switchingDraftEditor, setSwitchingDraftEditor] = useState(false)
  const draftReadyRef = useRef(false)
  const draftRevisionRef = useRef(0)
  const draftSessionIdRef = useRef<string | null>(null)
  const draftEditBlockedRef = useRef(false)
  const draftConflictRef = useRef(false)
  const draftWriteQueueRef = useRef<Promise<unknown>>(Promise.resolve())
  const draftAutosaveTimerRef = useRef<number | null>(null)
  const draftClearInProgressRef = useRef(false)
  const activePackageIdRef = useRef<number | null>(null)
  const activePackageRevisionRef = useRef<number | null>(null)
  const releasedPackageIdRef = useRef<number | null>(null)

  const [searchQuery, setSearchQuery] = useState("")
  // Debounced search to avoid re-filtering on every keystroke
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(searchQuery)
  const [screeningFilter, setScreeningFilter] = useState<ScreeningFilter>("all")
  const [statusFilter, setStatusFilter] = useState<"All" | "Not checked" | "Potentially French" | "Not French" | "Duplicate" | "Detected">("All")

  // useRef hook for the file input
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!workspaceSlug) return
    const packageId = Number(new URLSearchParams(window.location.search).get("package"))
    const browsePackages = new URLSearchParams(window.location.search).get("browse") === "excels"
    if (Number.isSafeInteger(packageId) && packageId > 0) setPreferredPackageId(packageId)
    if ((Number.isSafeInteger(packageId) && packageId > 0) || browsePackages) setPackageBrowserOpen(true)
  }, [workspaceSlug])
  const packageNotificationStorageKey = workspaceSlug
    ? `search-helper:${workspaceSlug}:${authenticatedUserId ?? authenticatedDisplayName ?? "member"}:dismissed-package-notifications`
    : null
  const instructionNotificationStorageKey = workspaceSlug
    ? `search-helper:${workspaceSlug}:${authenticatedUserId ?? authenticatedDisplayName ?? "member"}:dismissed-instruction-notifications`
    : null

  useEffect(() => {
    if (!packageNotificationStorageKey) return
    try {
      const stored = JSON.parse(sessionStorage.getItem(packageNotificationStorageKey) ?? "[]")
      setDismissedPackageNotifications(new Set(Array.isArray(stored) ? stored.filter(Number.isSafeInteger) : []))
    } catch {
      setDismissedPackageNotifications(new Set())
    }
  }, [packageNotificationStorageKey])

  useEffect(() => {
    if (!instructionNotificationStorageKey) return
    try {
      const stored = JSON.parse(sessionStorage.getItem(instructionNotificationStorageKey) ?? "[]")
      setDismissedInstructionNotifications(new Set(Array.isArray(stored) ? stored.filter((value) => typeof value === "string") : []))
    } catch { setDismissedInstructionNotifications(new Set()) }
  }, [instructionNotificationStorageKey])

  const dismissPackageNotification = useCallback((packageId: number) => {
    setDismissedPackageNotifications((current) => {
      const next = new Set(current).add(packageId)
      if (packageNotificationStorageKey) sessionStorage.setItem(packageNotificationStorageKey, JSON.stringify([...next]))
      return next
    })
  }, [packageNotificationStorageKey])

  // Admin instruction ids are a separate sequence, so their keys carry an "admin:" prefix.
  const dismissInstructionNotifications = useCallback((items: Array<{ id: number; revision: number }>, prefix = "") => {
    setDismissedInstructionNotifications((current) => {
      const next = new Set(current)
      items.forEach((item) => next.add(`${prefix}${item.id}:${item.revision}`))
      if (instructionNotificationStorageKey) sessionStorage.setItem(instructionNotificationStorageKey, JSON.stringify([...next]))
      return next
    })
  }, [instructionNotificationStorageKey])

  const refreshActivePackages = useCallback(async () => {
    if (!workspaceSlug) return
    try {
      const response = await fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/packages?active=mine`, { cache: "no-store" })
      const result = response.ok ? await response.json() : { packages: [] }
      setActivePackages(Array.isArray(result.packages) ? result.packages : [])
    } catch {
      setActivePackages([])
    }
  }, [workspaceSlug])

  useEffect(() => { void refreshActivePackages() }, [refreshActivePackages])
  useEffect(() => {
    if (!workspaceSlug) return
    fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/instructions?notifications=unviewed`, { cache: "no-store" })
      .then(async (response) => response.ok ? response.json() : { instructions: [] })
      .then((result) => setInstructionNotifications(Array.isArray(result.instructions) ? result.instructions : []))
      .catch(() => setInstructionNotifications([]))
  }, [workspaceSlug])
  const isWorkspaceAdmin = workspace?.canManagePackages === true
  // Platform owners can edit the shared French dictionary straight from the contact list.
  const isPlatformAdmin = workspace?.isPlatformAdmin === true
  const [dictionaryBusy, setDictionaryBusy] = useState(false)
  useEffect(() => {
    if (!workspaceSlug || !isWorkspaceAdmin) { setAdminInstructionNotifications([]); return }
    fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/admin-instructions`, { cache: "no-store" })
      .then(async (response) => response.ok ? response.json() : { instructions: [] })
      .then((result) => setAdminInstructionNotifications(Array.isArray(result.instructions) ? result.instructions : []))
      .catch(() => setAdminInstructionNotifications([]))
  }, [isWorkspaceAdmin, workspaceSlug])
  const storagePrefix = workspaceSlug
    ? `search-helper:${workspaceSlug}:${authenticatedUserId ?? authenticatedDisplayName ?? "member"}`
    : "search-helper:legacy"
  const storageKey = useCallback((key: string) => `${storagePrefix}:${key}`, [storagePrefix])
  const draftSessionStorageKey = workspaceSlug
    ? `${storagePrefix}:draft-editor-session`
    : null
  const applyServerDraft = useCallback((draft: any) => {
    activePackageRevisionRef.current = draft.packageAssignmentRevision ?? null
    activePackageIdRef.current = draft.packageId ?? null
    setPackageAssignmentLocked(Boolean(draft.packageId))
    setContacts(Array.isArray(draft.contacts) ? draft.contacts : [])
    setGlobalNotes(draft.globalNotes || "")
    setTerritoryZipcode(draft.territoryZipcode || "")
    setTerritoryPageRange(draft.territoryPageRange || "")
    setLastVerifiedId(draft.lastVerifiedId || draft.lastVerifiedContactId || null)
    draftRevisionRef.current = Number(draft.revision) || 0
    setDraftRevision(draftRevisionRef.current)
  }, [])
  const blockDraftEditing = useCallback((draft: any | null) => {
    if (draftAutosaveTimerRef.current != null) {
      window.clearTimeout(draftAutosaveTimerRef.current)
      draftAutosaveTimerRef.current = null
    }
    if (draft) {
      setServerDraft(draft)
      applyServerDraft(draft)
    }
    draftEditBlockedRef.current = true
    setDraftEditBlocked(true)
    setDraftStatus("conflict")
  }, [applyServerDraft])
  useEffect(() => {
    if (!workspaceSlug || (!draftSessionLoading && !draftEditBlocked)) return
    const preventBackgroundShortcuts = (event: KeyboardEvent) => {
      const dialog = document.querySelector('[role="alertdialog"]')
      if (dialog?.contains(event.target as Node)) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener("keydown", preventBackgroundShortcuts, true)
    return () => window.removeEventListener("keydown", preventBackgroundShortcuts, true)
  }, [draftEditBlocked, draftSessionLoading, workspaceSlug])
  const chooseViewType = useCallback((view: ViewType) => {
    localStorage.setItem(storageKey("viewTypeExplicit"), "true")
    setViewType(view)
  }, [storageKey])
  const chooseAreaColoring = useCallback((enabled: boolean) => {
    localStorage.setItem(storageKey("colorByArea"), String(enabled))
    setColorByArea(enabled)
  }, [storageKey])

  // Update the memoized filtered contacts
  const potentiallyFrenchContacts = useMemo(() => {
    return contacts.filter((contact) => contact.status === "Potentially French")
  }, [contacts])

  // Update debounced search query after a short delay
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearchQuery(searchQuery), 250)
    return () => clearTimeout(t)
  }, [searchQuery])

  const hasScreening = useMemo(() => contacts.some((contact) => contact.screening), [contacts])
  const filteredContacts = useMemo(() => {
    return contacts.filter((contact) => {
      if (screeningFilter !== "all" && hasScreening && contact.screening?.decision !== screeningFilter) return false
      // Apply status filter
      if (statusFilter !== "All" && contact.status !== statusFilter) {
        return false
      }

      // Apply "needs update" filter if enabled
      if (showUpdateNeeded && !contact.needAddressUpdate && !contact.needPhoneUpdate) {
        return false
      }

      // Apply search query filter (debounced)
      if (debouncedSearchQuery) {
        const query = debouncedSearchQuery.toLowerCase()
        return (
          contact.firstName.toLowerCase().includes(query) ||
          contact.lastName.toLowerCase().includes(query) ||
          contact.fullName.toLowerCase().includes(query) ||
          contact.address.toLowerCase().includes(query) ||
          contact.city.toLowerCase().includes(query) ||
          contact.zipcode.toLowerCase().includes(query) ||
          contact.phone.toLowerCase().includes(query) ||
          contact.notes.toLowerCase().includes(query)
        )
      }

      return true
    })
  }, [contacts, debouncedSearchQuery, statusFilter, showUpdateNeeded, screeningFilter, hasScreening])

  // "Mark as Not French" only makes sense for contacts the auto-detector
  // already flagged — only show it when every selected contact is "Detected".
  const canMarkSelectedNotFrench = useMemo(() => {
    if (selectedContacts.length === 0) return false
    const selectedSet = new Set(selectedContacts)
    return contacts.filter((c) => selectedSet.has(c.id)).every((c) => c.status === "Detected")
  }, [contacts, selectedContacts])

  // Update statistics calculations
  const notCheckedCount = useMemo(() => contacts.filter((c) => c.status === "Not checked").length, [contacts])
  const potentiallyFrenchCount = useMemo(
    () => contacts.filter((c) => c.status === "Potentially French").length,
    [contacts],
  )
  const notFrenchCount = useMemo(() => contacts.filter((c) => c.status === "Not French").length, [contacts])

  const detectedCount = useMemo(() => contacts.filter((c) => c.status === "Detected").length, [contacts])

  const potentiallyFrenchPercentage = useMemo(
    () => (contacts.length > 0 ? Math.round((potentiallyFrenchCount / contacts.length) * 100) : 0),
    [contacts, potentiallyFrenchCount],
  )

  // Load contacts and notes from localStorage on component mount
  useEffect(() => {
    draftReadyRef.current = false
    setDraftSessionLoading(Boolean(workspaceSlug))
    draftEditBlockedRef.current = false
    draftConflictRef.current = false
    setDraftEditBlocked(false)
    setServerDraft(null)
    const savedContacts = localStorage.getItem(storageKey("contacts"))
    const savedNotes = localStorage.getItem(storageKey("globalNotes"))
    const savedZipcode = localStorage.getItem(storageKey("territoryZipcode"))
    const savedPageRange = localStorage.getItem(storageKey("territoryPageRange"))
    const savedViewType = localStorage.getItem(storageKey("viewType")) as ViewType | null
    const savedAreaColoring = localStorage.getItem(storageKey("colorByArea"))
    const hasExplicitViewType = localStorage.getItem(storageKey("viewTypeExplicit")) === "true"

    if (savedContacts) {
      try {
        setContacts(JSON.parse(savedContacts))
      } catch (e) {
        console.error("Error loading saved contacts:", e)
      }
    }

    if (savedNotes) {
      setGlobalNotes(savedNotes)
    }

    if (savedZipcode) {
      setTerritoryZipcode(savedZipcode)
    }

    if (savedPageRange) {
      setTerritoryPageRange(savedPageRange)
    }

    if (hasExplicitViewType && (savedViewType === "list" || savedViewType === "grid")) {
      setViewType(savedViewType)
    } else if (window.matchMedia("(max-width: 639px)").matches) {
      setViewType("grid")
    } else if (savedViewType === "list" || savedViewType === "grid") {
      setViewType(savedViewType)
    }
    setColorByArea(savedAreaColoring === "true")

    // Load saved user ID from localStorage, or prompt them to enter one
    const savedUserId = authenticatedDisplayName || localStorage.getItem(storageKey("userId"))
    if (savedUserId) {
      setUserId(savedUserId)
    } else if (!workspaceSlug) {
      // No userId = first-time visitor. Open the login dialog.
      // After they save their name, the save handler will show the overview prompt.
      setTimeout(() => setIsUserIdDialogOpen(true), 500)
    }

    // Add keyboard shortcuts
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ctrl+F for search focus
      if (e.ctrlKey && e.key === "f") {
        e.preventDefault()
        document.getElementById("search-contacts")?.focus()
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    if (!workspaceSlug) {
      draftReadyRef.current = true
      setDraftSessionLoading(false)
      return () => window.removeEventListener("keydown", handleKeyDown)
    }

    let cancelled = false
    const sessionId = getOrCreateDraftSessionId(draftSessionStorageKey ?? `${storagePrefix}:draft-editor-session`)
    draftSessionIdRef.current = sessionId
    setDraftSessionId(sessionId)
    fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/draft/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "open", sessionId }),
    })
      .then(async (response) => {
        const result = await response.json()
        if (cancelled) return
        if (response.status === 409 && result.code === "DRAFT_EDITING_ELSEWHERE") {
          blockDraftEditing(result.server ?? null)
          return
        }
        if (!response.ok) throw new Error(result.error || "Unable to load the server draft")
        applyServerDraft(result.draft)
        setDraftStatus("saved")
      })
      .catch(() => {
        if (!cancelled) {
          draftEditBlockedRef.current = true
          setDraftEditBlocked(true)
          setDraftStatus("offline")
        }
      })
      .finally(() => {
        if (!cancelled) {
          draftReadyRef.current = true
          setDraftSessionLoading(false)
        }
      })

    return () => {
      cancelled = true
      window.removeEventListener("keydown", handleKeyDown)
    }
  }, [applyServerDraft, authenticatedDisplayName, blockDraftEditing, draftSessionStorageKey, storageKey, storagePrefix, workspaceSlug])

  useEffect(() => {
    if (!workspaceSlug || !draftSessionId || draftSessionLoading || draftEditBlocked || contacts.length === 0) return
    const heartbeat = () => {
      void fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/draft/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "heartbeat", sessionId: draftSessionId }),
      }).then(async (response) => {
        if (response.status !== 409) return
        const result = await response.json()
        if (result.code === "DRAFT_EDIT_SESSION_REPLACED") blockDraftEditing(result.server ?? null)
      }).catch(() => undefined)
    }
    const timer = window.setInterval(heartbeat, 30_000)
    return () => window.clearInterval(timer)
  }, [blockDraftEditing, contacts.length, draftEditBlocked, draftSessionId, draftSessionLoading, workspaceSlug])

  useEffect(() => {
    if (!workspaceSlug) return
    fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/settings`, { cache: "no-store" })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => {
        const zipcodes = data?.congregation?.settings?.searchTerritoryZipcodes
        if (Array.isArray(zipcodes)) setConfiguredTerritoryZipcodes(new Set(zipcodes.map(String)))
      })
      .catch(() => undefined)
  }, [workspaceSlug])

  useEffect(() => {
    if (!workspaceSlug) return
    let cancelled = false
    fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/team/zipcodes`, { cache: "no-store" })
      .then((response) => response.ok ? response.json() : [])
      .then((data) => {
        const rows = Array.isArray(data) ? data : data?.rows ?? []
        if (cancelled || !Array.isArray(rows)) return
        const nextAreas: string[] = Array.isArray(data?.areas) ? data.areas.map(String) : []
        const nextAreaByZipcode = new Map<string, string>()
        for (const row of rows) {
          const area = String(row?.territory ?? "").trim()
          const zipcode = String(row?.zipcode ?? "").trim()
          if (!area || !zipcode) continue
          nextAreaByZipcode.set(zipcode, area)
          if (!nextAreas.some((value) => value.localeCompare(area, undefined, { sensitivity: "accent" }) === 0)) nextAreas.push(area)
        }
        setAreaByZipcode(nextAreaByZipcode)
        setAreaOrder(nextAreas)
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [workspaceSlug])

  // Save contacts to localStorage whenever they change
  // Debounced save of contacts to localStorage to avoid frequent writes
  useEffect(() => {
    const handle = setTimeout(() => {
      try {
        if (contacts.length > 0) {
          localStorage.setItem(storageKey("contacts"), JSON.stringify(contacts))
        } else {
          localStorage.removeItem(storageKey("contacts"))
        }
      } catch (e) {
        console.error("Failed to save contacts to localStorage", e)
      }
    }, 500)

    return () => clearTimeout(handle)
  }, [contacts, storageKey])

  // Save global notes to localStorage whenever they change
  // Debounce global notes saves to avoid frequent writes
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        localStorage.setItem(storageKey("globalNotes"), globalNotes)
      } catch (e) {
        console.error("Error saving globalNotes:", e)
      }
    }, 500)

    return () => clearTimeout(t)
  }, [globalNotes, storageKey])

  // Save view type to localStorage whenever it changes
  useEffect(() => {
    localStorage.setItem(storageKey("viewType"), viewType)
  }, [storageKey, viewType])

  // Save zipcode to localStorage whenever it changes
  useEffect(() => {
    localStorage.setItem(storageKey("territoryZipcode"), territoryZipcode)
  }, [storageKey, territoryZipcode])

  // Save page range to localStorage whenever it changes
  useEffect(() => {
    localStorage.setItem(storageKey("territoryPageRange"), territoryPageRange)
  }, [storageKey, territoryPageRange])

  const saveDraftSnapshot = useCallback((snapshot: DraftSaveSnapshot) => {
    if (!workspaceSlug) return Promise.resolve(null)
    const sessionId = draftSessionIdRef.current
    const save = draftWriteQueueRef.current.catch(() => undefined).then(async () => {
      if (draftEditBlockedRef.current) {
        const error = new Error("This editing session is no longer active.") as Error & { code?: string }
        error.code = "DRAFT_EDIT_SESSION_REPLACED"
        throw error
      }
      if (!sessionId) throw new Error("Editing session is not ready.")
      setDraftStatus("saving")
      const response = await fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/draft`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...snapshot, revision: draftRevisionRef.current, draftSessionId: sessionId }),
      })
      const result = await response.json()
      if (response.status === 409) {
        if (result.code === "DRAFT_EDIT_SESSION_REPLACED") {
          blockDraftEditing(result.server ?? null)
        } else {
          if (draftAutosaveTimerRef.current != null) {
            window.clearTimeout(draftAutosaveTimerRef.current)
            draftAutosaveTimerRef.current = null
          }
          draftConflictRef.current = true
          setServerDraft(result.server ?? null)
          setDraftStatus("conflict")
        }
        const error = new Error(result.error || "Draft conflict.") as Error & { code?: string }
        error.code = result.code === "DRAFT_EDIT_SESSION_REPLACED" ? result.code : "DRAFT_CONFLICT"
        throw error
      }
      if (!response.ok) throw new Error(result.error || "Draft save failed")
      draftRevisionRef.current = result.revision
      setDraftRevision(result.revision)
      draftConflictRef.current = false
      setDraftStatus("saved")
      return result
    })
    draftWriteQueueRef.current = save.then(() => undefined, () => undefined)
    return save
  }, [blockDraftEditing, workspaceSlug])

  const beforeDraftReplacement = useCallback(async () => {
    if (draftAutosaveTimerRef.current != null) {
      window.clearTimeout(draftAutosaveTimerRef.current)
      draftAutosaveTimerRef.current = null
    }
    await draftWriteQueueRef.current.catch(() => undefined)
    if (draftEditBlockedRef.current || !draftSessionIdRef.current) {
      throw new Error("Switch editing to this device before opening an Excel.")
    }
    if (draftConflictRef.current) {
      throw new Error("Resolve the draft conflict before opening an Excel.")
    }
    return draftRevisionRef.current
  }, [])

  // PostgreSQL is authoritative while connected; the namespaced cache above
  // remains available for offline recovery.
  useEffect(() => {
    if (!workspaceSlug || !draftReadyRef.current || draftSessionLoading || draftEditBlocked || draftConflictRef.current || draftClearInProgressRef.current) return
    const snapshot: DraftSaveSnapshot = {
      contacts, globalNotes, territoryZipcode, territoryPageRange, lastVerifiedId,
      packageId: activePackageIdRef.current,
      packageAssignmentRevision: activePackageRevisionRef.current,
    }
    const timer = window.setTimeout(() => {
      if (draftAutosaveTimerRef.current === timer) draftAutosaveTimerRef.current = null
      void saveDraftSnapshot(snapshot).catch((error) => {
        const code = (error as Error & { code?: string }).code
        if (code !== "DRAFT_CONFLICT" && code !== "DRAFT_EDIT_SESSION_REPLACED") setDraftStatus("offline")
      })
    }, 1000)
    draftAutosaveTimerRef.current = timer
    return () => {
      window.clearTimeout(timer)
      if (draftAutosaveTimerRef.current === timer) draftAutosaveTimerRef.current = null
    }
  }, [contacts, draftEditBlocked, draftSessionId, draftSessionLoading, globalNotes, lastVerifiedId, saveDraftSnapshot, territoryPageRange, territoryZipcode, workspaceSlug])

  // Reset copied state after 2 seconds
  useEffect(() => {
    if (copiedId) {
      const timer = setTimeout(() => {
        setCopiedId(null)
      }, 2000)
      return () => clearTimeout(timer)
    }
  }, [copiedId])

  // Function to toggle contact expanded state
  const toggleContactExpanded = useCallback((id: string) => {
    setContacts((prevContacts) =>
      prevContacts.map((contact) => (contact.id === id ? { ...contact, isExpanded: !contact.isExpanded } : contact)),
    )
  }, [])

  // Updated file upload function for the new format
  useEffect(() => {
    if (!workspaceSlug) return
    const params = new URLSearchParams(window.location.search)
    const zipcode = params.get("uploadZip")?.trim() ?? ""
    const range = params.get("uploadPages")?.match(/^(\d+)-(\d+)$/)
    if (!/^\d{5}$/.test(zipcode) || !range) return
    const pageStart = Number(range[1])
    const pageEnd = Number(range[2])
    if (pageStart >= 1 && pageEnd >= pageStart) setUploadPreset({ zipcode, pageStart, pageEnd })
  }, [workspaceSlug])

  const clearUploadPreset = useCallback(() => {
    setUploadPreset(null)
    const url = new URL(window.location.href)
    url.searchParams.delete("uploadZip")
    url.searchParams.delete("uploadPages")
    window.history.replaceState(window.history.state, "", url)
  }, [])

  const handleFileUpload = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) {
      console.log("No file selected")
      return
    }

    console.log("File selected:", file.name)
    setIsLoading(true)
    setError(null)

    try {
      const processedContacts = (await readContactsExcel(file)).map((contact) => ({
        ...contact,
        id: Math.random().toString(36).substring(2, 11),
        status: "Not checked" as const,
        notes: "",
        isExpanded: false,
        checkedOnTPS: false,
        checkedOnOTM: false,
        checkedOnForebears: false,
        checkedOnOrigin: false,
        needAddressUpdate: false,
        needPhoneUpdate: false,
        territoryStatus: false, // Initialize territory status
      }))

      // Mark duplicate addresses before setting state
      const seen = new Map<string, boolean>()
      const deduped = processedContacts.map((c) => {
        const key = `${c.address} ${c.city} ${c.zipcode}`.toLowerCase().replace(/\s+/g, " ").trim()
        if (!key) return c
        if (seen.has(key)) return { ...c, status: "Duplicate" as const }
        seen.set(key, true)
        return c
      })

      if (workspaceSlug) {
        setPendingPackageUpload({
          filename: file.name,
          contacts: deduped.map(({ firstName, lastName, fullName, address, city, zipcode, phone }) => ({
            firstName, lastName, fullName, address, city, zipcode, phone,
          })),
          ...uploadPresetRef.current,
        })
        if (uploadPresetRef.current) clearUploadPreset()
      } else {
        setContacts(deduped)
        setFileUploaded(true)
      }
      // Run French name detection automatically after import (non-blocking)
      if (!workspaceSlug) setTimeout(() => {
        try {
          ; (detectFrenchNames as any)?.(false, deduped, true)
        } catch (e) {
          console.warn("detectFrenchNames not available yet", e)
        }
      }, 50)
    } catch (error) {
      if (error instanceof ExcelColumnsError) {
        setError(error.message)
        toast.error("Invalid file format", {
          description: `${error.problems.length} column${error.problems.length > 1 ? "s" : ""} missing or misplaced. Check the error details above.`,
          duration: 6000,
        })
        return
      }
      console.error("Error parsing Excel file:", error)
      setError(`Error parsing Excel file: ${error instanceof Error ? error.message : "Unknown error"}`)
      setContacts([])
    } finally {
      setIsLoading(false)
    }
  }, [clearUploadPreset, workspaceSlug])

  const loadPackageDraft = useCallback((draft: any, packageRow?: { id: number; name: string; isMine?: boolean; state?: string }) => {
    activePackageRevisionRef.current = draft.packageAssignmentRevision ?? null
    activePackageIdRef.current = draft.packageId ?? null
    const nextContacts = Array.isArray(draft.contacts) ? draft.contacts : []
    setContacts(nextContacts)
    // Screened packages open on Keep, the names most worth checking first.
    setScreeningFilter(nextContacts.some((contact: EnhancedContact) => contact.screening) ? "keep" : "all")
    setGlobalNotes(draft.globalNotes || "")
    setTerritoryZipcode(draft.territoryZipcode || "")
    setTerritoryPageRange(draft.territoryPageRange || "")
    setLastVerifiedId(draft.lastVerifiedId || draft.lastVerifiedContactId || null)
    const revision = Number(draft.revision) || 0
    draftRevisionRef.current = revision
    setDraftRevision(revision)
    setDraftStatus("saved")
    setFileUploaded(true)
    setPackageAssignmentLocked(true)
    setSelectedContacts([])
    setError(null)
    if (packageRow?.id) {
      setActivePackages((current) => [
        { id: packageRow.id, name: packageRow.name, state: "in_progress", isMine: Boolean(packageRow.isMine) },
        ...current.filter((item) => item.id !== packageRow.id),
      ])
    }
    void refreshActivePackages()
    if (!draft.resumed) setTimeout(() => {
      try { ;(detectFrenchNames as any)?.(false, nextContacts, true) } catch (error) { console.warn("Unable to detect names", error) }
    }, 50)
  }, [refreshActivePackages])

  // Function to update last verified ID and record interaction time
  const updateLastInteraction = useCallback((id: string) => {
    setLastVerifiedId(id)
    localStorage.setItem(storageKey("lastVerifiedId"), id)

    // Update the contact's last interaction timestamp
    setContacts((prevContacts) => prevContacts.map((c) => (c.id === id ? { ...c, lastInteraction: new Date() } : c)))
  }, [storageKey])

  // Update the searchOnTruePeopleSearch function to use fullName and zipcode
  const searchOnTruePeopleSearch = useCallback(
    (contact: EnhancedContact) => {
      if (!contact.fullName || !contact.zipcode) {
        toast.error("Contact name and zipcode are required for search")
        return
      }

      // Create the search URL
      const searchUrl = `https://www.truepeoplesearch.com/results?name=${encodeURIComponent(
        contact.fullName,
      )}&citystatezip=${encodeURIComponent(contact.zipcode)}`

      // Mark as checked but don't change status
      setContacts((prevContacts) => prevContacts.map((c) => (c.id === contact.id ? { ...c, checkedOnTPS: true } : c)))

      // Set as last verified
      updateLastInteraction(contact.id)

      // Open in a new tab
      window.open(searchUrl, "_blank")
    },
    [updateLastInteraction],
  )

  const markForebearsChecked = useCallback((contactId: string) => {
    setContacts((current) => current.map((item) => item.id === contactId
      ? { ...item, checkedOnForebears: true } : item))
    updateLastInteraction(contactId)
  }, [updateLastInteraction])

  const lastForebearsOpenRef = useRef(0)
  const forebearsOpenedRef = useRef(false)
  const [forebearsNotice, setForebearsNotice] = useState<ForebearsNoticeState>(null)
  const clearForebearsNotice = useCallback(() => setForebearsNotice(null), [])

  const copySurname = useCallback(async (surname: string) => {
    try {
      await navigator.clipboard.writeText(surname.trim())
      return true
    } catch {
      toast.error("Failed to copy surname to clipboard")
      return false
    }
  }, [])

  // Copy only: lets users search with Forebears already open in another window, with no page load.
  const copyForebearsSurname = useCallback(async (contact: EnhancedContact) => {
    if (!normalizeSurname(contact.lastName)) {
      toast.error("Last name is required for Forebears search")
      return
    }
    if (await copySurname(contact.lastName)) {
      markForebearsChecked(contact.id)
      toast.success(`Copied "${contact.lastName.trim()}"`)
    }
  }, [copySurname, markForebearsChecked])

  // Reuses one named Forebears tab and copies the surname, so rapid clicks don't hammer the site.
  const searchOnForebears = useCallback(async (contact: EnhancedContact) => {
    if (!normalizeSurname(contact.lastName)) {
      toast.error("Last name is required for Forebears search")
      return
    }
    markForebearsChecked(contact.id)
    await copySurname(contact.lastName)
    const surname = contact.lastName.trim()
    const now = Date.now()
    // Browsers can drop the window handle, so remember "opened before" for this browser session instead.
    let openedBefore = forebearsOpenedRef.current
    try { openedBefore = openedBefore || window.sessionStorage.getItem("forebears-tab-opened") === "1" } catch { /* storage unavailable */ }
    if (openedBefore) setForebearsNotice({ surname, id: now })
    if (now - lastForebearsOpenRef.current < 2000) return
    lastForebearsOpenRef.current = now
    // The named target reloads the existing Forebears tab, or opens it if it was closed.
    const forebearsWindow = window.open(forebearsSurnameUrl(contact.lastName), "forebears")
    forebearsOpenedRef.current = true
    try { window.sessionStorage.setItem("forebears-tab-opened", "1") } catch { /* storage unavailable */ }
    try { forebearsWindow?.focus() } catch { /* browsers may block focusing another tab */ }
  }, [copySurname, markForebearsChecked])

  // Update the copyAndSearchOTM function to copy contact name and use the new URL
  const copyAndSearchOTM = useCallback(
    async (contact: EnhancedContact) => {
      // Copy the contact name to the clipboard
      try {
        await navigator.clipboard.writeText(contact.fullName)
        setCopiedId(contact.id)
      } catch (err) {
        console.error("Failed to copy contact name: ", err)
        toast.error("Failed to copy contact name to clipboard")
        return
      }

      // Create the OTM search URL
      const otmSearchUrl = "https://mobile.onlineterritorymanager.com/AddrSearch.php"

      // Mark as checked but don't change status
      setContacts((prevContacts) => prevContacts.map((c) => (c.id === contact.id ? { ...c, checkedOnOTM: true } : c)))

      // Set as last verified
      updateLastInteraction(contact.id)

      // Open in a new tab
      window.open(otmSearchUrl, "_blank")
    },
    [updateLastInteraction],
  )

  const searchOrigin = useCallback(
    (contact: Pick<EnhancedContact, "id" | "lastName" | "fullName">, refresh = false) => {
      const lookupRequest = ++originLookupRequest.current
      const surname = normalizeSurname(contact.lastName)
      if (!surname) {
        toast.error("Last name is required for origin research")
        return
      }
      toast.dismiss("welcome-back")
      setOriginLookup({ surname, contactId: contact.id, contactName: contact.fullName,
        entry: null, loading: true, error: null, progress: "Step 1 of 3: Luna is checking Forebears for the countries where this surname is most common.",
        forebearsTab: null })
      if (!workspaceSlug) {
        setOriginLookup((current) => current && current.contactId === contact.id
          ? { ...current, loading: false, error: "Origin research is available in a workspace." } : current)
        return
      }
      const isCurrent = () => originLookupRequest.current === lookupRequest
      const post = async (stage: "web" | "forebears") => {
        const response = await fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/surname-origins`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ surname, refresh, stage, contactId: contact.id, contactName: contact.fullName }),
        })
        const data = await response.json()
        if (!response.ok) throw new Error(data.error || "Origin research failed")
        return data as { entry: SurnameOriginEntry | null; cached: boolean; forebearsUnavailable?: boolean }
      }
      const update = (patch: Partial<NonNullable<typeof originLookup>>) =>
        setOriginLookup((current) => current?.contactId === contact.id && current.surname === surname
          ? { ...current, ...patch } : current)
      void (async () => {
        // Step 1: Forebears. A cached surname is answered here without searching again.
        const forebears = await post("forebears")
        if (!isCurrent()) return
        let entry = forebears.entry
        if (!entry) {
          // Step 2: Forebears named no countries, so search the web for the surname's origin.
          update({ progress: `Step 2 of 3: ${forebears.forebearsUnavailable ? "Luna could not read Forebears" : "Forebears listed no countries"}, so Luna is searching the web for this surname's origin.` })
          const web = await post("web")
          if (!isCurrent()) return
          // The flags only describe an unclear result; an origin found here came from the web, not Forebears.
          entry = web.entry!.origins.length ? web.entry! : { ...web.entry!, forebearsFallback: !forebears.forebearsUnavailable,
            forebearsUnavailable: forebears.forebearsUnavailable === true }
        }
        setContacts((current) => current.map((item) => item.id === contact.id ? { ...item, checkedOnOrigin: true } : item))
        if (entry.origins.length) {
          updateLastInteraction(contact.id)
          update({ entry, loading: false, progress: null })
          return
        }
        // Step 3: nothing found anywhere, so open Forebears for the user. The browser may block a tab opened after a delay.
        const forebearsTab = window.open(forebearsSurnameUrl(surname), "_blank")
        if (forebearsTab) {
          forebearsTab.opener = null
          markForebearsChecked(contact.id)
        } else toast.info("Origin unclear. Use the highlighted Open Forebears button to check manually.")
        update({ entry, loading: false, progress: null, forebearsTab: forebearsTab ? "opened" : "blocked" })
      })().catch((error) => {
        if (!isCurrent()) return
        update({ loading: false, progress: null, error: error instanceof Error ? error.message : "Please try again." })
      })
    },
    [markForebearsChecked, updateLastInteraction, workspaceSlug],
  )

  // Update the handleStatusChange function
  const handleStatusChange = useCallback(
    (id: string, newStatus: EnhancedContact["status"]) => {
      setContacts((prevContacts) =>
        prevContacts.map((contact) => (contact.id === id ? { ...contact, status: newStatus } : contact)),
      )

      // Set the last verified ID when a contact is marked as Potentially French
      if (newStatus === "Potentially French") {
        updateLastInteraction(id)
      }
    },
    [updateLastInteraction],
  )

  // Update the handleNotesChange function
  const handleNotesChange = useCallback((id: string, newNotes: string) => {
    setContacts((prevContacts) =>
      prevContacts.map((contact) => (contact.id === id ? { ...contact, notes: newNotes } : contact)),
    )
  }, [storageKey])

  // Update the handleAddressUpdateChange function
  const handleAddressUpdateChange = useCallback((id: string, needAddressUpdate: boolean) => {
    setContacts((prevContacts) =>
      prevContacts.map((contact) =>
        contact.id === id ? { ...contact, needAddressUpdate: needAddressUpdate } : contact,
      ),
    )
  }, [])

  // Update the handlePhoneUpdateChange function
  const handlePhoneUpdateChange = useCallback((id: string, needPhoneUpdate: boolean) => {
    setContacts((prevContacts) =>
      prevContacts.map((contact) => (contact.id === id ? { ...contact, needPhoneUpdate: needPhoneUpdate } : contact)),
    )
  }, [])

  // Function to update contact field
  const updateContactField = useCallback((id: string, field: keyof BaseContact, value: string) => {
    setContacts((prevContacts) =>
      prevContacts.map((contact) => {
        if (contact.id !== id) return contact

        const updatedContact = { ...contact, [field]: value }

        // Auto-check "address needs update" when address field is edited
        if (field === "address" || field === "city") {
          updatedContact.needAddressUpdate = true
          // Auto-set status to "Potentially French" when address is edited
          updatedContact.status = "Potentially French"
        }

        // Auto-check "phone needs update" when phone field is edited
        if (field === "phone") {
          updatedContact.needPhoneUpdate = true
          // Auto-set status to "Potentially French" when phone is edited
          updatedContact.status = "Potentially French"
        }

        // Auto-set territory status when zipcode is changed:
        // true = different territory (zipcode not in the known list), false = same territory
        if (field === "zipcode") {
          const TERRITORY_ZIPCODES = new Set([
            "20101","20102","20103","20104","20105","20108","20109","20110","20111","20112",
            "20113","20117","20118","20119","20120","20121","20122","20124","20129","20131",
            "20132","20134","20135","20136","20137","20141","20142","20143","20146","20147",
            "20148","20151","20152","20153","20155","20156","20158","20159","20160","20163",
            "20164","20165","20166","20167","20168","20169","20170","20171","20172","20175",
            "20176","20177","20178","20180","20181","20182","20187","20190","20191","20192",
            "20193","20194","20195","20196","20197","22003","22009","22015","22025","22026",
            "22027","22030","22031","22032","22033","22034","22035","22036","22037","22038",
            "22039","22040","22041","22042","22043","22044","22045","22046","22047","22060",
            "22066","22067","22079","22081","22082","22092","22093","22095","22101","22102",
            "22103","22106","22107","22108","22109","22110","22111","22112","22113","22114",
            "22115","22116","22117","22118","22119","22120","22121","22122","22124","22125",
            "22134","22135","22150","22151","22152","22153","22154","22155","22156","22157",
            "22158","22159","22160","22161","22172","22180","22181","22182","22183","22184",
            "22185","22191","22192","22193","22194","22195","22199","22201","22202","22203",
            "22204","22205","22206","22207","22208","22209","22210","22211","22212","22213",
            "22214","22215","22216","22217","22218","22219","22222","22223","22225","22226",
            "22227","22229","22230","22234","22240","22241","22242","22243","22244","22245",
            "22246","22301","22302","22303","22304","22305","22306","22307","22308","22309",
            "22310","22311","22312","22313","22314","22315","22320","22321","22331","22332",
            "22333","22334","22336","22401","22402","22403","22404","22405","22406","22407",
            "22412","22430","22463","22471","22554","22555","22556","22712",
          ])
          const isOutside = !(configuredTerritoryZipcodes ?? TERRITORY_ZIPCODES).has(value.trim())
          updatedContact.territoryStatus = isOutside
          if (isOutside && value.trim()) {
            toast.warning("Outside territory", {
              description: `Zipcode ${value.trim()} is not within your territory.`,
              duration: 4000,
            })
          }
        }

        // If we're updating first or last name, recalculate the full name
        if (field === "firstName" || field === "lastName") {
          updatedContact.fullName = `${field === "firstName" ? value : contact.firstName} ${field === "lastName" ? value : contact.lastName
            }`.trim()
        }

        return updatedContact
      }),
    )
  }, [configuredTerritoryZipcodes])

  // Handler to create and add a new contact
  const handleAddContactSubmit = useCallback(async () => {
    // Basic validation
    const firstName = (newContactForm.firstName || "").trim()
    const lastName = (newContactForm.lastName || "").trim()
    const fullName = `${firstName} ${lastName}`.trim()

    if (!fullName) {
      toast.error("Please enter at least a first or last name")
      return
    }

    const contact: EnhancedContact = {
      firstName,
      lastName,
      fullName,
      address: String(newContactForm.address || ""),
      city: String(newContactForm.city || ""),
      zipcode: String(newContactForm.zipcode || ""),
      phone: String(newContactForm.phone || ""),
      id: Math.random().toString(36).substring(2, 11),
      status: "Not checked",
      notes: String(newContactForm.notes || ""),
      isExpanded: false,
      checkedOnTPS: false,
      checkedOnOTM: false,
      checkedOnForebears: false,
      checkedOnOrigin: false,
      needAddressUpdate: false,
      needPhoneUpdate: false,
      territoryStatus: false,
    }

    // Run detection for this new contact
    try {
      await loadDictionaryIfNeeded()
      const surname = contact.lastName || contact.fullName || ""
      const matched = isPotentiallyFrench(surname)
      if (matched) contact.status = "Detected"
    } catch (e) {
      console.warn("name-detection not available", e)
    }

    // Add to UI first
    setContacts((prev) => [contact, ...prev])

    // Persist to localStorage via action (keeps behavior consistent)
    try {
      await persistContact(contact)
    } catch (e) {
      console.warn("Failed to persist contact to localStorage", e)
    }

    // Reset form and close dialog
    setNewContactForm({ firstName: "", lastName: "", address: "", city: "", zipcode: "", phone: "", fullName: "", notes: "" })
    setIsAddContactOpen(false)
    toast.success("Contact added")
  }, [newContactForm])

  // Update the deleteContact function
  const deleteContact = useCallback((id: string) => {
    setContacts((prevContacts) => prevContacts.filter((contact) => contact.id !== id))
  }, [])

  // Function to handle batch status updates
  const updateBatchStatus = useCallback(
    (newStatus: EnhancedContact["status"]) => {
      if (selectedContacts.length === 0) {
        toast.error("Please select contacts to update")
        return
      }

      setContacts((prevContacts) =>
        prevContacts.map((contact) =>
          selectedContacts.includes(contact.id) ? { ...contact, status: newStatus } : contact,
        ),
      )

      // Show success message
      toast.success(`Updated ${selectedContacts.length} contacts to "${newStatus}" status`)
    },
    [selectedContacts],
  )

  // After a dictionary edit, update "Detected" across the list: rows that no longer match go back
  // to "Not checked", unchecked rows that now match become "Detected". Other statuses and rows
  // someone marked as not French are left alone.
  const refreshDictionaryMatches = useCallback(async () => {
    await loadDictionaryIfNeeded(true)
    setContacts((prev) => prev.map((contact) => {
      const matched = isPotentiallyFrench(contact.lastName || contact.fullName || "")
      if (contact.status === "Detected" && !matched) return { ...contact, status: "Not checked", frenchNameMatched: false }
      if (contact.status === "Not checked" && matched && contact.nameFeedback !== "not-french") return { ...contact, status: "Detected", frenchNameMatched: true }
      return contact
    }))
  }, [])

  const undoDictionaryChange = useCallback(async (action: "add" | "remove", names: string[]) => {
    try {
      await changeDictionary(action, names)
      await refreshDictionaryMatches()
      toast.success(action === "add" ? `Put ${names.join(", ")} back in the dictionary.` : `Removed ${names.join(", ")} from the dictionary again.`)
    } catch (error) {
      toast.error(`Undo failed: ${(error as Error).message}`)
    }
  }, [refreshDictionaryMatches])

  // User correction of the automated French-name detection, kept separate
  // from the workflow `status` field so it survives status changes and can
  // later be mined (via the submissions JSONB) to improve the dictionary.
  // Only available in bulk via the batch action bar, and only for contacts
  // currently "Detected" — since that status was the detector's call being
  // corrected, it's reset to "Not checked" rather than left as a stale
  // "Detected" label. (Positive feedback is implied by marking a contact's
  // status "Potentially French" instead.)
  const markSelectedAsNotFrenchName = useCallback(async () => {
    if (selectedContacts.length === 0) {
      toast.error("Please select contacts to update")
      return
    }
    const selectedSet = new Set(selectedContacts)
    const selectedRows = contacts.filter((contact) => selectedSet.has(contact.id))

    setContacts((prevContacts) =>
      prevContacts.map((contact) =>
        selectedSet.has(contact.id)
          ? { ...contact, nameFeedback: "not-french", status: "Not checked" }
          : contact,
      ),
    )
    const marked = `Marked ${selectedRows.length} contact${selectedRows.length !== 1 ? "s" : ""} as Not French names`
    if (!isPlatformAdmin) {
      toast.success(marked)
      return
    }

    // Platform owners: also take the matching surnames out of the shared dictionary.
    const names = surnamesToRemove(selectedRows.map((contact) => contact.lastName || ""))
    if (names.length > MAX_QUICK_DICTIONARY_NAMES) {
      toast.error(`${marked}. Select fewer people to change the dictionary (up to ${MAX_QUICK_DICTIONARY_NAMES} names at once).`)
      return
    }
    setDictionaryBusy(true)
    try {
      const removed = await changeDictionary("remove", names)
      await refreshDictionaryMatches()
      if (!removed.length) {
        toast.success(`${marked}. Their surnames weren't in the dictionary.`)
        return
      }
      toast.success(`${marked} and removed ${removed.join(", ")} from the dictionary.`, {
        duration: 10000,
        action: { label: "Undo", onClick: () => void undoDictionaryChange("add", removed) },
      })
    } catch (error) {
      toast.error(`${marked}, but the dictionary wasn't changed: ${(error as Error).message}`)
    } finally {
      setDictionaryBusy(false)
    }
  }, [contacts, selectedContacts, isPlatformAdmin, refreshDictionaryMatches, undoDictionaryChange])

  // Platform owners: add the selected people's whole surnames to the shared dictionary.
  const addSelectedToDictionary = useCallback(async () => {
    const selectedSet = new Set(selectedContacts)
    const selectedRows = contacts.filter((contact) => selectedSet.has(contact.id))
    const names = surnamesToAdd(selectedRows.map((contact) => contact.lastName || ""))
    if (!names.length) {
      toast.error("The selected people have no surname to add")
      return
    }
    if (names.length > MAX_QUICK_DICTIONARY_NAMES) {
      toast.error(`Select fewer people (up to ${MAX_QUICK_DICTIONARY_NAMES} surnames at once)`)
      return
    }
    setDictionaryBusy(true)
    try {
      const added = await changeDictionary("add", names)
      // The admin has just said these surnames are French, so drop any earlier "not French" mark.
      setContacts((prev) => prev.map((contact) =>
        selectedSet.has(contact.id) && contact.nameFeedback === "not-french" ? { ...contact, nameFeedback: undefined } : contact))
      await refreshDictionaryMatches()
      if (!added.length) {
        toast.success(`${names.join(", ")} ${names.length === 1 ? "is" : "are"} already in the dictionary.`)
        return
      }
      toast.success(`Added ${added.join(", ")} to the dictionary.`, {
        duration: 10000,
        action: { label: "Undo", onClick: () => void undoDictionaryChange("remove", added) },
      })
    } catch (error) {
      toast.error(`The dictionary wasn't changed: ${(error as Error).message}`)
    } finally {
      setDictionaryBusy(false)
    }
  }, [contacts, selectedContacts, refreshDictionaryMatches, undoDictionaryChange])

  // Function to toggle contact selection
  const toggleContactSelection = useCallback((id: string) => {
    setSelectedContacts((prev) => {
      if (prev.includes(id)) {
        return prev.filter((contactId) => contactId !== id)
      } else {
        return [...prev, id]
      }
    })
  }, [])

  // Function to select/deselect all contacts
  const toggleSelectAll = useCallback(() => {
    if (selectedContacts.length === filteredContacts.length) {
      setSelectedContacts([])
    } else {
      setSelectedContacts(filteredContacts.map((c) => c.id))
    }
  }, [filteredContacts, selectedContacts])

  // Function to filter contacts that need updates
  const filterContactsNeedingUpdates = useCallback(() => {
    setShowUpdateNeeded((prev) => !prev)
  }, [])

  // Add a quick navigation feature to jump to the last verified contact
  // Add this function after the filterContactsNeedingUpdates function
  const scrollToLastVerified = useCallback(() => {
    if (lastVerifiedId) {
      const element = document.getElementById(`contact-row-${lastVerifiedId}`)
      if (element) {
        element.scrollIntoView({ behavior: "smooth", block: "center" })

        // Highlight the row temporarily
        element.classList.add("bg-green-200", "dark:bg-green-800")
        setTimeout(() => {
          element.classList.remove("bg-green-200", "dark:bg-green-800")
        }, 2000)
      }
    }
  }, [lastVerifiedId])

  // Add this useEffect to load the last verified ID from localStorage
  useEffect(() => {
    const savedLastVerifiedId = localStorage.getItem(storageKey("lastVerifiedId"))
    if (savedLastVerifiedId) {
      setLastVerifiedId(savedLastVerifiedId)
    }
  }, [])

  // One bookmark per list: setting it elsewhere moves it. Stored on the contact so it syncs with the draft.
  const toggleBookmark = useCallback((id: string) => {
    setContacts((prev) => {
      const alreadyBookmarked = prev.some((c) => c.id === id && c.bookmarked)
      return prev.map((c) => {
        if (c.id === id) return { ...c, bookmarked: !alreadyBookmarked }
        return c.bookmarked ? { ...c, bookmarked: false } : c
      })
    })
  }, [])

  // Remember the furthest row the user has scrolled to as a fallback when nothing is bookmarked.
  // Scrolling back up never moves it, so returning to the top of the list doesn't lose their place.
  const saveScrollAnchor = useCallback(() => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[id^="contact-row-"]'))
    const idOf = (row: HTMLElement) => row.id.replace("contact-row-", "")
    let firstVisible = -1
    for (let i = 0; i < rows.length; i++) {
      const rect = rows[i].getBoundingClientRect()
      if (rect.bottom > 80) {
        if (rect.top < window.innerHeight) firstVisible = i
        break
      }
    }
    if (firstVisible < 0) return
    try {
      const savedId = localStorage.getItem(storageKey("scrollAnchorId"))
      const savedIndex = savedId ? rows.findIndex((row) => idOf(row) === savedId) : -1
      if (firstVisible > savedIndex) localStorage.setItem(storageKey("scrollAnchorId"), idOf(rows[firstVisible]))
    } catch {}
  }, [storageKey])
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden") saveScrollAnchor() }
    document.addEventListener("visibilitychange", onHide)
    window.addEventListener("pagehide", saveScrollAnchor)
    return () => {
      document.removeEventListener("visibilitychange", onHide)
      window.removeEventListener("pagehide", saveScrollAnchor)
    }
  }, [saveScrollAnchor])

  const jumpToContact = useCallback((id: string) => {
    const element = document.getElementById(`contact-row-${id}`)
    if (!element) return
    element.scrollIntoView({ behavior: "smooth", block: "center" })
    element.classList.add("bg-green-200", "dark:bg-green-800")
    setTimeout(() => element.classList.remove("bg-green-200", "dark:bg-green-800"), 2000)
  }, [])

  // Offer resume only for the draft restored at startup, never for a new contact interaction.
  const resumeToastChecked = useRef(false)
  useEffect(() => {
    if (resumeToastChecked.current || !draftReadyRef.current || draftSessionLoading) return
    resumeToastChecked.current = true
    if (draftEditBlocked || originLookup || contacts.length === 0) return

    const lastContact = lastVerifiedId ? contacts.find((c) => c.id === lastVerifiedId) : undefined
    const bookmarked = contacts.find((c) => c.bookmarked)
    let scrollAnchor: typeof bookmarked
    try {
      const anchorId = localStorage.getItem(storageKey("scrollAnchorId"))
      scrollAnchor = anchorId ? contacts.find((c) => c.id === anchorId) : undefined
    } catch {}
    // A manual bookmark wins over the automatic scroll position.
    const stopped = bookmarked ?? (scrollAnchor && scrollAnchor.id !== lastContact?.id ? scrollAnchor : undefined)
    if (!lastContact && !stopped) return

    // Small delay so the page has rendered the contact rows first
    const timer = setTimeout(() => {
      toast("Welcome back!", {
        id: "welcome-back",
        description: lastContact
          ? `Pick up where you left off — last verified: ${lastContact.fullName}`
          : `Pick up where you stopped: ${stopped!.fullName}`,
        duration: 10000,
        action: {
          label: lastContact ? "Resume" : bookmarked ? "Go to bookmark" : "Go to where I stopped",
          onClick: () => jumpToContact((lastContact ?? stopped!).id),
        },
        cancel: lastContact && stopped
          ? { label: bookmarked ? "Go to bookmark" : "Where I stopped", onClick: () => jumpToContact(stopped.id) }
          : undefined,
      })
    }, 1200)

    return () => clearTimeout(timer)
  }, [contacts, draftEditBlocked, draftSessionLoading, jumpToContact, lastVerifiedId, originLookup, storageKey])

  // Add keyboard shortcuts for batch operations
  // Add this to the useEffect for keyboard shortcuts
  const deleteSelectedContacts = useCallback(() => {
    if (selectedContacts.length === 0) {
      toast.error("Please select contacts to delete")
      return
    }
    setIsDeleteConfirmOpen(true)
  }, [selectedContacts])

  const confirmDeleteSelectedContacts = useCallback(() => {
    setContacts((prevContacts) => prevContacts.filter((contact) => !selectedContacts.includes(contact.id)))
    setSelectedContacts([])
    toast.success(`Deleted ${selectedContacts.length} contact${selectedContacts.length !== 1 ? "s" : ""}`)
  }, [selectedContacts])

  // Function to mark selected contacts as done (Potentially French)
  const markSelectedAsDone = useCallback(() => {
    if (selectedContacts.length === 0) {
      toast.error("Please select contacts to mark as done")
      return
    }

    updateBatchStatus("Potentially French")
    setSelectedContacts([])
  }, [selectedContacts, updateBatchStatus])

  // Function to export data
  const exportData = useCallback(() => {
    const dataToExport = {
      contacts,
      globalNotes,
      territoryZipcode,
      territoryPageRange,
      lastVerifiedId,
      exportDate: new Date().toISOString(),
      version: "2.0",
    }

    const jsonString = JSON.stringify(dataToExport, null, 2)
    const blob = new Blob([jsonString], { type: "application/json" })
    const url = URL.createObjectURL(blob)

    const a = document.createElement("a")
    a.href = url
    a.download = `otm-helper-export-${new Date().toLocaleDateString().replace(/\//g, "-")}.json`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }, [contacts, globalNotes, territoryZipcode, territoryPageRange, lastVerifiedId])

  // Automated detection of French-looking names using utils/french-name-detection
  const detectFrenchNames = useCallback(
    async (onlySelected = false, contactsToCheck?: EnhancedContact[], forceRefresh = false) => {
      const sourceContacts = contactsToCheck ?? contacts

      if (!sourceContacts || sourceContacts.length === 0) {
        toast.error("No contacts loaded")
        return
      }

      setIsDetecting(true)
      await loadDictionaryIfNeeded(forceRefresh)

      const targetIds = onlySelected && selectedContacts.length > 0 ? new Set(selectedContacts) : null

      let changed = 0

      // If contactsToCheck was provided (freshly imported), update directly from it
      if (contactsToCheck) {
        const updated = contactsToCheck.map((c) => {
          if (targetIds && !targetIds.has(c.id)) return c
          const surname = c.lastName || c.fullName || ""
          const matched = isPotentiallyFrench(surname)
          if (matched) changed++
          return { ...c, frenchNameMatched: matched, status: matched ? "Detected" : c.status }
        })
        setContacts(updated)
      } else {
        setContacts((prev) =>
          prev.map((c) => {
            if (targetIds && !targetIds.has(c.id)) return c
            const surname = c.lastName || c.fullName || ""
            const matched = isPotentiallyFrench(surname)
            if (matched) changed++
            return { ...c, frenchNameMatched: matched, status: matched ? "Detected" : c.status }
          }),
        )
      }

      setIsDetecting(false)
      toast.success(`Name detection completed. Marked ${changed} contacts as Detected.`)
    },
    [contacts, selectedContacts],
  )

  // Detect contacts sharing the same address and mark duplicates (keeps the first, marks the rest)
  const detectDuplicateAddresses = useCallback((sourceContacts?: EnhancedContact[]) => {
    const base = sourceContacts ?? contacts
    if (!base || base.length === 0) return 0

    const seen = new Map<string, string>() // normalized address -> first contact id
    let duplicateCount = 0

    const updated = base.map((c) => {
      // Normalize: lowercase, collapse whitespace
      const normalized = `${c.address} ${c.city} ${c.zipcode}`
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim()

      if (!normalized) return c

      if (seen.has(normalized)) {
        if (c.status !== "Duplicate") {
          duplicateCount++
          return { ...c, status: "Duplicate" as const }
        }
        return c
      }

      seen.set(normalized, c.id)
      return c
    })

    setContacts(updated)

    if (!sourceContacts) {
      toast.success(`Duplicate detection complete. Marked ${duplicateCount} contact${duplicateCount !== 1 ? "s" : ""} as Duplicate.`)
    }

    return duplicateCount
  }, [contacts])

  // Function to import data
  const importData = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return

    const reader = new FileReader()
    reader.onload = (e) => {
      try {
        const importedData = JSON.parse(e.target?.result as string)

        if (!importedData.contacts || !Array.isArray(importedData.contacts)) {
          throw new Error("Invalid data format")
        }

        activePackageIdRef.current = null
        setPackageAssignmentLocked(false)
        setContacts(importedData.contacts)
        if (importedData.globalNotes) setGlobalNotes(importedData.globalNotes)
        if (importedData.territoryZipcode) setTerritoryZipcode(importedData.territoryZipcode)
        if (importedData.territoryPageRange) setTerritoryPageRange(importedData.territoryPageRange)
        if (importedData.lastVerifiedId) setLastVerifiedId(importedData.lastVerifiedId)

        toast.success("Data imported successfully!")
      } catch (error) {
        console.error("Error importing data:", error)
        toast.error("Error importing data. Please check the file format.")
      }
    }
    reader.readAsText(file)
  }, [])

  // Function to share data via email
  const shareData = useCallback(() => {
    const dataToExport = {
      contacts,
      globalNotes,
      territoryZipcode,
      territoryPageRange,
      lastVerifiedId,
      exportDate: new Date().toISOString(),
      version: "2.0",
    }

    const jsonString = JSON.stringify(dataToExport)
    const subject = encodeURIComponent("OTM Helper Data")
    const body = encodeURIComponent(
      "Please find attached the OTM Helper data.\n\n" +
      "To use this data:\n" +
      "1. Save the JSON content below to a file with .json extension\n" +
      "2. Import it using the Import button in the OTM Helper app\n\n" +
      "--- JSON DATA BELOW ---\n\n" +
      jsonString,
    )

    window.location.href = `mailto:?subject=${subject}&body=${body}`
  }, [contacts, globalNotes, territoryZipcode, territoryPageRange, lastVerifiedId])

  // Add this function after the shareData function
  const exportToExcel = useCallback(async () => {
    if (contacts.length === 0) {
      toast.error("No contacts to export")
      return
    }

    const XLSX = await import("xlsx")

    // Determine which contacts to export (all or selected)
    const contactsToExport =
      selectedContacts.length > 0 ? contacts.filter((contact) => selectedContacts.includes(contact.id)) : contacts

    // Create worksheet data
    const wsData = [
      [
        "Contact Name",
        "House Number",
        "Direction",
        "Street Name",
        "Apt Num",
        "City",
        "ZIP Code",
        "Phone Number",
        "Status",
        "Notes",
      ],
    ]

    contactsToExport.forEach((contact) => {
      const { houseNumber, direction, streetName, aptNum } = parseAddress(contact.address)

      wsData.push([
        contact.fullName,
        houseNumber,
        direction,
        streetName,
        aptNum,
        contact.city,
        contact.zipcode,
        contact.phone,
        contact.status,
        contact.notes,
      ])
    })

    // Create workbook and worksheet
    const wb = XLSX.utils.book_new()
    const ws = XLSX.utils.aoa_to_sheet(wsData)

    // Add worksheet to workbook
    XLSX.utils.book_append_sheet(wb, ws, "Contacts")

    // Generate Excel file in memory
    const excelBuffer = XLSX.write(wb, { bookType: "xlsx", type: "array" })

    // Create a Blob from the buffer
    const blob = new Blob([excelBuffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })

    // Create downloa  { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })

    // Create download link
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `otm-contacts-${new Date().toLocaleDateString().replace(/\//g, "-")}.xlsx`

    // Append to body, click and remove
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)

    // Clean up
    URL.revokeObjectURL(url)

    // Show success message
    const exportCount = contactsToExport.length
    const selectionText = selectedContacts.length > 0 ? "selected" : "all"
    toast.success(`Successfully exported ${exportCount} ${selectionText} contacts to Excel`)
  }, [contacts, selectedContacts, parseAddress])

  // Add a new function to export only Potentially French contacts
  // Add this after the exportToExcel function

  const exportPotentiallyFrenchToCSV = useCallback((stateValue: string) => {
    if (contacts.length === 0) {
      toast.error("No contacts to export")
      return
    }

    // Filter only Potentially French contacts
    const frenchContacts = contacts.filter((contact) => contact.status === "Potentially French")

    if (frenchContacts.length === 0) {
      toast.error("No Potentially French contacts found to export")
      return
    }

    // Helper function to escape CSV fields
    const escapeCSV = (field: string) => {
      if (field === null || field === undefined) return ""
      const stringField = String(field)
      // If field contains comma, quote, or newline, wrap in quotes and escape quotes
      if (stringField.includes(',') || stringField.includes('"') || stringField.includes('\n')) {
        return `"${stringField.replace(/"/g, '""')}"`
      }
      return stringField
    }

    // Create CSV header
    const headers = [
      "Contact Name",
      "House Number",
      "Direction",
      "Street Name",
      "Apt Num",
      "City",
      "ZIP Code",
      "Phone Number",
      "State",
    ]

    // Create CSV rows
    const rows = frenchContacts.map((contact) => {
      const { houseNumber, direction, streetName, aptNum } = parseAddress(contact.address)

      return [
        contact.fullName,
        houseNumber,
        direction,
        streetName,
        aptNum,
        contact.city,
        contact.zipcode,
        contact.phone,
        stateValue,
      ].map(escapeCSV).join(',')
    })

    // Combine header and rows
    const csvContent = [headers.map(escapeCSV).join(','), ...rows].join('\n')

    // Create a Blob from the CSV content
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" })

    // Create download link
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `french-contacts-${new Date().toLocaleDateString().replace(/\//g, "-")}.csv`

    // Append to body, click and remove
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)

    // Clean up
    URL.revokeObjectURL(url)

    // Show success message
    toast.success(`Successfully exported ${frenchContacts.length} Potentially French contacts to CSV`)

    // Close dialog and reset state value
    setIsExportStateDialogOpen(false)
    setExportStateValue("")
  }, [contacts, parseAddress])

  // Send work to admin for review
  const sendForReview = useCallback(async () => {
    if (draftEditBlockedRef.current) return
    if (!userId) {
      setIsUserIdDialogOpen(true)
      return
    }
    if (contacts.length === 0) {
      toast.error("No contacts to submit. Please import contacts first.")
      return
    }

    setIsSendingReview(true)
    try {
      let revisionToSubmit = draftRevisionRef.current
      if (workspaceSlug) {
        if (draftAutosaveTimerRef.current != null) {
          window.clearTimeout(draftAutosaveTimerRef.current)
          draftAutosaveTimerRef.current = null
        }
        const savedDraft = await saveDraftSnapshot({
          contacts,
          globalNotes,
          territoryZipcode,
          territoryPageRange,
          lastVerifiedId,
          packageId: activePackageIdRef.current,
          packageAssignmentRevision: activePackageRevisionRef.current,
        })
        if (!savedDraft) throw new Error("Unable to save draft")
        revisionToSubmit = savedDraft.revision
        draftRevisionRef.current = revisionToSubmit
        setDraftRevision(revisionToSubmit)
        setDraftStatus("saved")
      }

      const res = await fetch(workspaceSlug ? `/api/c/${encodeURIComponent(workspaceSlug)}/submissions` : "/api/submissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(workspaceSlug ? { draftRevision: revisionToSubmit, draftSessionId: draftSessionIdRef.current } : {
          userId, contacts, globalNotes, territoryZipcode, territoryPageRange,
        }),
      })

      if (res.ok) {
        toast.success(`Work submitted for review! (${contacts.length} contacts sent as "${userId}")`)
        const submittedPackageId = activePackageIdRef.current
        if (submittedPackageId != null) setActivePackages((current) => current.filter((item) => item.id !== submittedPackageId))
        void refreshActivePackages()
        // Ask if they'd like to start a new session
        setTimeout(() => setIsPostExportDialogOpen(true), 1000)
      } else {
        const data = await res.json()
        if (res.status === 409 && data.code === "DRAFT_EDIT_SESSION_REPLACED") {
          blockDraftEditing(data.server ?? null)
          return
        }
        toast.error(`Submission failed: ${data.error ?? "Unknown error"}`)
      }
    } catch (err) {
      const code = (err as Error & { code?: string }).code
      if (code === "DRAFT_EDIT_SESSION_REPLACED") {
        toast.error("This Excel is being edited on another device. Switch editing to this device to continue.")
      } else if (code === "DRAFT_CONFLICT") {
        toast.error("This draft changed elsewhere. Resolve the conflict before submitting.")
      } else {
        toast.error("Submission failed. Check your connection and try again.")
      }
    } finally {
      setIsSendingReview(false)
    }
  }, [blockDraftEditing, contacts, globalNotes, lastVerifiedId, refreshActivePackages, saveDraftSnapshot, territoryPageRange, territoryZipcode, userId, workspaceSlug])

  // Modify the startNewSession function to reset the file input element
  const startNewSession = useCallback(() => {
    if (contacts.length > 0) {
      setIsNewSessionConfirmOpen(true)
    } else {
      toast.error("No active session to clear.")
    }
  }, [contacts])

  const clearCurrentSession = useCallback(() => {
    draftConflictRef.current = false
    setServerDraft(null)
    // Package progress is retained independently of the personal draft.
    activePackageIdRef.current = null
    activePackageRevisionRef.current = null
    // Clear all data
    setContacts([])
    setGlobalNotes("")
    setTerritoryZipcode("")
    setTerritoryPageRange("")
    setLastVerifiedId(null)
    setSelectedContacts([])
    setSearchQuery("")
    setStatusFilter("All")
    setShowUpdateNeeded(false)
    setError(null)

    // Reset the file input element
    if (fileInputRef.current) {
      fileInputRef.current.value = ""
    }

    // Clear localStorage
    localStorage.removeItem(storageKey("contacts"))
    localStorage.removeItem(storageKey("globalNotes"))
    localStorage.removeItem(storageKey("territoryZipcode"))
    localStorage.removeItem(storageKey("territoryPageRange"))
    localStorage.removeItem(storageKey("lastVerifiedId"))
    localStorage.removeItem(storageKey("scrollAnchorId"))
    if (workspaceSlug) {
      if (draftAutosaveTimerRef.current != null) {
        window.clearTimeout(draftAutosaveTimerRef.current)
        draftAutosaveTimerRef.current = null
      }
      draftClearInProgressRef.current = true
      setDraftStatus("saving")
      const pendingWrites = draftWriteQueueRef.current
      const clearingDraft = (async () => {
        try {
          await pendingWrites.catch(() => undefined)
          const response = await fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/draft`, {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ draftSessionId: draftSessionIdRef.current }),
          })
          const result = await response.json()
          if (response.status === 409 && result.code === "DRAFT_EDIT_SESSION_REPLACED") {
            blockDraftEditing(result.server ?? null)
            return
          }
          if (!response.ok) throw new Error(result.error || "Unable to clear the draft")
          draftRevisionRef.current = 0
          setDraftRevision(0)
          setDraftStatus("saved")
        } catch {
          setDraftStatus("offline")
        } finally {
          draftClearInProgressRef.current = false
        }
      })()
      draftWriteQueueRef.current = clearingDraft.then(() => undefined, () => undefined)
    }

    setFileUploaded(false)
    setPackageAssignmentLocked(false)
  }, [blockDraftEditing, storageKey, workspaceSlug])

  const confirmNewSession = useCallback(() => {
    clearCurrentSession()
    toast.success("New session started. All data has been cleared.")
  }, [clearCurrentSession])

  const handlePackageBrowserOpenChange = useCallback((open: boolean) => {
    if (!open && releasedPackageIdRef.current != null) {
      const releasedPackageId = releasedPackageIdRef.current
      releasedPackageIdRef.current = null
      if (activePackageIdRef.current === releasedPackageId) clearCurrentSession()
    }
    setPackageBrowserOpen(open)
  }, [clearCurrentSession])

  // Function to get status icon
  const getStatusIcon = useCallback((status: EnhancedContact["status"]) => {
    switch (status) {
      case "Potentially French":
        return <CheckCircle2 className="h-4 w-4 text-green-500" />
      case "Not checked":
        return <XCircle className="h-4 w-4 text-blue-500" />
      case "Duplicate":
        return <RefreshCw className="h-4 w-4 text-amber-500" />
      case "Not French":
        return <CircleSlash className="h-4 w-4 text-red-500" />
    }
  }, [])

  // Add a new function to handle territory status changes
  const handleTerritoryStatusChange = useCallback((id: string, territoryStatus: boolean) => {
    setContacts((prevContacts) => {
      const updated = prevContacts.map((contact) =>
        contact.id === id ? { ...contact, territoryStatus } : contact
      )
      if (territoryStatus) {
        const contact = prevContacts.find((c) => c.id === id)
        toast.warning("Outside territory", {
          description: `${contact?.fullName || "This contact"}'s address is not within your territory.`,
          duration: 4000,
        })
      }
      return updated
    })
  }, [])

  // Function to find the most recently interacted contact
  const findMostRecentContact = useCallback(() => {
    if (contacts.length === 0) return null

    let mostRecentContact = contacts[0]
    let mostRecentTime = mostRecentContact.lastInteraction ? new Date(mostRecentContact.lastInteraction) : new Date(0)

    contacts.forEach((contact) => {
      if (contact.lastInteraction) {
        const interactionTime = new Date(contact.lastInteraction)
        if (interactionTime > mostRecentTime) {
          mostRecentContact = contact
          mostRecentTime = interactionTime
        }
      }
    })

    return mostRecentContact.id
  }, [contacts])

  // Function to jump to the most recently interacted contact
  const scrollToRecentContact = useCallback(() => {
    const recentContactId = findMostRecentContact()
    if (recentContactId) {
      const element = document.getElementById(`contact-row-${recentContactId}`)
      if (element) {
        element.scrollIntoView({ behavior: "smooth", block: "center" })

        // Highlight the row temporarily
        element.classList.add("bg-green-200", "dark:bg-green-800")
        setTimeout(() => {
          element.classList.remove("bg-green-200", "dark:bg-green-800")
        }, 2000)
      }
    } else {
      toast.error("No recent contact interaction found")
    }
  }, [findMostRecentContact])

  // Add keyboard shortcuts for batch operations
  // Add this to the useEffect for keyboard shortcuts
  useEffect(() => {
    // Add keyboard shortcuts
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ctrl+F for search focus
      if (e.ctrlKey && e.key === "f") {
        e.preventDefault()
        document.getElementById("search-contacts")?.focus()
      }

      // Ctrl+1 for "Not checked" status (for selected contacts)
      if (e.ctrlKey && e.key === "1" && selectedContacts.length > 0) {
        e.preventDefault()
        updateBatchStatus("Not checked")
      }

      // Ctrl+2 for "Potentially French" status (for selected contacts)
      if (e.ctrlKey && e.key === "2" && selectedContacts.length > 0) {
        e.preventDefault()
        updateBatchStatus("Potentially French")
      }

      // Ctrl+3 for "Not French" status (for selected contacts)
      if (e.ctrlKey && e.key === "3" && selectedContacts.length > 0) {
        e.preventDefault()
        updateBatchStatus("Not French")
      }

      // Ctrl+A to select/deselect all contacts
      if (e.ctrlKey && e.key === "a") {
        e.preventDefault()
        toggleSelectAll()
      }

      // Ctrl+G to toggle between grid and list view
      if (e.ctrlKey && e.key === "g") {
        e.preventDefault()
        chooseViewType(viewType === "list" ? "grid" : "list")
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [chooseViewType, toggleSelectAll, updateBatchStatus, selectedContacts, viewType])

  // Global keyboard shortcut for creating a contact (Ctrl+N)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // ignore when typing in inputs or textareas
      const active = document.activeElement as HTMLElement | null
      const tag = active?.tagName?.toLowerCase()
      const isTyping = tag === "input" || tag === "textarea" || active?.isContentEditable

      if ((e.ctrlKey || e.metaKey) && (e.key === "j" || e.key === "J")) {
        // allow when typing in the search box (id="search-contacts") but not other inputs
        const allowWhenSearchFocused = active?.id === "search-contacts"
        if (isTyping && !allowWhenSearchFocused) return
        e.preventDefault()
        setIsAddContactOpen(true)
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [])

  // Add a separate useEffect for the CSV export shortcut that runs after exportPotentiallyFrenchToCSV is defined
  useEffect(() => {
    const handleExportShortcut = (e: KeyboardEvent) => {
      // Ctrl+E to export to CSV
      if (e.ctrlKey && e.key === "e") {
        e.preventDefault()
        setIsExportStateDialogOpen(true)
      }
    }

    window.addEventListener("keydown", handleExportShortcut)
    return () => window.removeEventListener("keydown", handleExportShortcut)
  }, [])

  const reloadServerDraft = useCallback(() => {
    if (!serverDraft || draftEditBlockedRef.current) return
    applyServerDraft(serverDraft)
    setServerDraft(null)
    draftConflictRef.current = false
    setDraftStatus("saved")
  }, [applyServerDraft, serverDraft])

  const switchDraftEditing = useCallback(async () => {
    if (!workspaceSlug || !draftSessionIdRef.current || switchingDraftEditor) return
    setSwitchingDraftEditor(true)
    try {
      await draftWriteQueueRef.current.catch(() => undefined)
      const response = await fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/draft/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "switch", sessionId: draftSessionIdRef.current }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || "Unable to switch editing to this device.")
      applyServerDraft(result.draft)
      setServerDraft(null)
      draftEditBlockedRef.current = false
      setDraftEditBlocked(false)
      draftReadyRef.current = true
      setDraftStatus("saved")
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to switch editing to this device.")
    } finally {
      setSwitchingDraftEditor(false)
    }
  }, [applyServerDraft, switchingDraftEditor, workspaceSlug])

  const keepLocalDraft = useCallback(async () => {
    if (!workspaceSlug || !serverDraft || draftEditBlockedRef.current || !draftSessionIdRef.current) return
    try {
      await draftWriteQueueRef.current.catch(() => undefined)
      if (draftEditBlockedRef.current) return
      draftRevisionRef.current = Number(serverDraft.revision) || 0
      const packageId = serverDraft.packageId === activePackageIdRef.current ? activePackageIdRef.current : null
      const result = await saveDraftSnapshot({
          contacts,
          globalNotes,
          territoryZipcode,
          territoryPageRange,
          lastVerifiedId,
          packageId,
          packageAssignmentRevision: packageId == null ? null : activePackageRevisionRef.current,
      })
      if (!result) throw new Error("Unable to keep local draft")
      draftRevisionRef.current = result.revision
      setDraftRevision(result.revision)
      activePackageRevisionRef.current = result.packageAssignmentRevision ?? null
      activePackageIdRef.current = result.packageId ?? null
      setPackageAssignmentLocked(Boolean(result.packageId))
      setServerDraft(null)
      setDraftStatus("saved")
    } catch (error) {
      const code = (error as Error & { code?: string }).code
      if (code !== "DRAFT_EDIT_SESSION_REPLACED" && code !== "DRAFT_CONFLICT") setDraftStatus("offline")
    }
  }, [contacts, draftSessionId, globalNotes, lastVerifiedId, saveDraftSnapshot, serverDraft, territoryPageRange, territoryZipcode, workspaceSlug])

  return (
    <TooltipProvider>
      {workspaceSlug && (
        <AlertDialog open={draftSessionLoading || draftEditBlocked} onOpenChange={() => undefined}>
          <AlertDialogContent onEscapeKeyDown={(event) => event.preventDefault()}>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {draftSessionLoading ? "Loading your Excel" : serverDraft ? "Excel open on another device" : "Editing access unavailable"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {draftSessionLoading
                  ? "Checking the latest saved draft before editing."
                  : serverDraft
                    ? "This Excel is currently being edited on another device. Switch editing to this device to continue. The other device will no longer be able to save changes."
                    : "The app could not confirm editing access. Reconnect, then switch editing to this device to continue."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {!draftSessionLoading && (
              <AlertDialogFooter>
                <Button onClick={() => void switchDraftEditing()} disabled={switchingDraftEditor}>
                  {switchingDraftEditor ? "Switching…" : "Switch editing to this device"}
                </Button>
              </AlertDialogFooter>
            )}
          </AlertDialogContent>
        </AlertDialog>
      )}

      <FloatingProgress
        total={contacts.length}
        notChecked={notCheckedCount}
        potentiallyFrench={potentiallyFrenchCount}
        notFrench={notFrenchCount}
        detected={detectedCount}
      />

      {workspaceSlug ? (
        <PackageDialogs
          slug={workspaceSlug}
          draftSessionId={draftSessionId}
          pendingUpload={pendingPackageUpload}
          draftRevision={draftRevision}
          hasDraft={contacts.length > 0}
          browseOpen={packageBrowserOpen}
          preferredPackageId={preferredPackageId}
          canManagePackages={workspace?.canManagePackages === true}
          openRequest={packageOpenRequest}
          onBrowseOpenChange={handlePackageBrowserOpenChange}
          onPackageReleased={(packageId) => {
            releasedPackageIdRef.current = packageId
            void refreshActivePackages()
          }}
          beforePackageRelease={async (packageId) => {
            if (activePackageIdRef.current !== packageId) return
            await beforeDraftReplacement()
            await saveDraftSnapshot({
              contacts, globalNotes, territoryZipcode, territoryPageRange, lastVerifiedId,
              packageId, packageAssignmentRevision: activePackageRevisionRef.current,
            })
          }}
          onCancelUpload={() => {
            setPendingPackageUpload(null)
            if (fileInputRef.current) fileInputRef.current.value = ""
          }}
          onDraftLoaded={loadPackageDraft}
          onDraftConflict={(draft) => {
            setServerDraft(draft)
            draftConflictRef.current = true
            setDraftStatus("conflict")
          }}
          onEditSessionConflict={(draft) => blockDraftEditing(draft)}
          beforeDraftReplacement={beforeDraftReplacement}
        />
      ) : null}

      {/* ── Delete contacts confirmation ── */}
      <AlertDialog open={isDeleteConfirmOpen} onOpenChange={setIsDeleteConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {selectedContacts.length} contact{selectedContacts.length !== 1 ? "s" : ""}?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. The selected contact{selectedContacts.length !== 1 ? "s" : ""} will be permanently removed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700 text-white"
              onClick={confirmDeleteSelectedContacts}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── New session confirmation ── */}
      <AlertDialog open={isNewSessionConfirmOpen} onOpenChange={setIsNewSessionConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Start a new session?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently clear all contacts, notes, and territory data. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700 text-white"
              onClick={confirmNewSession}
            >
              Clear & start new
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Sticky navbar ── */}
      {!embedded && <header className="sticky top-0 z-50 w-full border-b border-gray-200 dark:border-gray-800 bg-white/80 dark:bg-gray-950/80 backdrop-blur-md shadow-sm">
        <div className="max-w-screen-2xl mx-auto px-4 h-14 flex items-center justify-between gap-3">

          {/* Left — wordmark + version + user badge */}
          <div className="flex items-center gap-2.5 min-w-0">
            {/* Coloured icon dot */}
            <div className="h-7 w-7 rounded-lg bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center shrink-0 shadow-sm">
              <span className="text-white text-xs font-black leading-none">O</span>
            </div>

            <div className="flex items-baseline gap-1.5 min-w-0">
              <span className="text-base font-bold tracking-tight text-gray-900 dark:text-white truncate">
                Name Search
              </span>
              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300 shrink-0">
                v2
              </span>
            </div>

            {/* User badge */}
            <div className="hidden sm:block w-px h-4 bg-gray-200 dark:bg-gray-700 mx-0.5" />
            {userId ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    onClick={() => { setUserIdInput(userId); setIsUserIdDialogOpen(true) }}
                    className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-green-100 hover:bg-green-200 dark:bg-green-900/30 dark:hover:bg-green-900/50 text-green-800 dark:text-green-300 text-xs font-medium transition-colors"
                  >
                    <UserCircle className="h-3.5 w-3.5" />
                    {userId}
                  </button>
                </TooltipTrigger>
                <TooltipContent>Click to change your name</TooltipContent>
              </Tooltip>
            ) : (
              <button
                onClick={() => setIsUserIdDialogOpen(true)}
                className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-500 dark:text-gray-400 text-xs font-medium transition-colors"
              >
                <UserCircle className="h-3.5 w-3.5" />
                Sign in
              </button>
            )}
          </div>

          {/* Right — actions */}
          <div className="flex items-center gap-2 shrink-0">

            {/* Team Progress */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="sm"
                  asChild
                  className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white border-0 shadow-sm"
                >
                  <a href={workspaceSlug ? `/c/${workspaceSlug}/team` : "/territories"}>
                    <MapPin className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline text-xs font-semibold">Team Progress</span>
                  </a>
                </Button>
              </TooltipTrigger>
              <TooltipContent>Open Team Progress</TooltipContent>
            </Tooltip>

            {/* Send for Review */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="sm"
                  onClick={sendForReview}
                  disabled={isSendingReview || contacts.length === 0}
                  className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white border-0 shadow-sm disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline text-xs font-semibold">
                    {isSendingReview ? "Sending…" : "Send for Review"}
                  </span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {userId ? `Submit your work as "${userId}"` : "Sign in first to submit your work"}
              </TooltipContent>
            </Tooltip>

            {/* More / burger menu */}
            <Input type="file" id="import-data" accept=".json" onChange={importData} className="hidden" />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="flex items-center gap-1 border-gray-200 dark:border-gray-700">
                  <MoreHorizontal className="h-4 w-4" />
                  <span className="hidden sm:inline text-xs">More</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem asChild>
                  <a href="/overview" className="flex items-center cursor-pointer w-full">
                    <BookOpen className="h-4 w-4 mr-2 text-blue-500" />
                    Feature Overview
                  </a>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-[10px] uppercase tracking-wide text-gray-400 px-2 py-1">Admin</DropdownMenuLabel>
                <DropdownMenuItem asChild>
                  <a href="/admin" className="flex items-center cursor-pointer w-full">
                    <ShieldCheck className="h-4 w-4 mr-2 text-purple-600" />
                    Admin Dashboard
                  </a>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setIsExportStateDialogOpen(true)}>
                  <FileSpreadsheet className="h-4 w-4 mr-2 text-green-600" />
                  Export CSV
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <label htmlFor="import-data" className="flex items-center cursor-pointer w-full">
                    <Import className="h-4 w-4 mr-2 text-amber-600" />
                    Import JSON
                  </label>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={exportData}>
                  <FileJson className="h-4 w-4 mr-2 text-blue-600" />
                  Export JSON (backup)
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Theme switcher */}
            <ThemeSwitcher />
          </div>
        </div>
      </header>}

      {workspaceSlug && (
        <div className="container mx-auto flex min-h-9 items-center justify-end gap-2 px-4 pt-3 text-xs text-muted-foreground" aria-live="polite">
          <span className="inline-flex items-center gap-1.5 rounded-full border bg-card px-2.5 py-1">
            <span className={`h-1.5 w-1.5 rounded-full ${draftStatus === "offline" || draftStatus === "conflict" ? "bg-amber-500" : draftStatus === "saving" || draftStatus === "loading" ? "bg-blue-500" : "bg-emerald-500"}`} />
            {draftStatus === "loading" ? "Loading draft" : draftStatus === "saving" ? "Saving" : draftStatus === "offline" ? "Offline · saved locally" : draftStatus === "conflict" ? "Draft conflict" : "Saved"}
          </span>
          {draftStatus === "conflict" && !draftEditBlocked && (
            <>
              <Button size="sm" variant="outline" className="h-8" onClick={reloadServerDraft}>Reload server copy</Button>
              <Button size="sm" className="h-8" onClick={keepLocalDraft}>Keep my copy</Button>
            </>
          )}
        </div>
      )}

      <main className={`container mx-auto px-4 py-8 ${originLookup ? selectedContacts.length ? "pb-[75vh]" : "pb-[60vh]" : "pb-24"}`}>

        {/* Add Contact Dialog (main page) */}
        <Dialog open={isAddContactOpen} onOpenChange={setIsAddContactOpen}>
          <DialogContent className="sm:max-w-[720px]">
            <DialogHeader>
              <DialogTitle>Add a new contact</DialogTitle>
              <DialogDescription>Fill out at minimum a first or last name, then save.</DialogDescription>
            </DialogHeader>

            <div className="grid gap-2 py-4 grid-cols-1 sm:grid-cols-2">
              <Input placeholder="First name" value={newContactForm.firstName || ""} onChange={(e) => setNewContactForm((s) => ({ ...s, firstName: e.target.value }))} />
              <Input placeholder="Last name" value={newContactForm.lastName || ""} onChange={(e) => setNewContactForm((s) => ({ ...s, lastName: e.target.value }))} />
              <Input placeholder="Address" value={newContactForm.address || ""} onChange={(e) => setNewContactForm((s) => ({ ...s, address: e.target.value }))} />
              <Input placeholder="City" value={newContactForm.city || ""} onChange={(e) => setNewContactForm((s) => ({ ...s, city: e.target.value }))} />
              <Input placeholder="Zipcode" value={newContactForm.zipcode || ""} onChange={(e) => setNewContactForm((s) => ({ ...s, zipcode: e.target.value }))} />
              <Input placeholder="Phone" value={newContactForm.phone || ""} onChange={(e) => setNewContactForm((s) => ({ ...s, phone: e.target.value }))} />
              <div className="sm:col-span-2">
                <Textarea placeholder="Notes (optional)" value={newContactForm.notes || ""} onChange={(e) => setNewContactForm((s) => ({ ...s, notes: e.target.value }))} />
              </div>
            </div>

            <div className="flex justify-end gap-2 mt-2">
              <Button variant="outline" onClick={() => setIsAddContactOpen(false)}>Cancel</Button>
              <Button onClick={async () => {
                const fn = (newContactForm.firstName || "").trim()
                const ln = (newContactForm.lastName || "").trim()
                if (!fn && !ln) {
                  toast.error('Please provide at least a first or last name')
                  return
                }

                const created: EnhancedContact = {
                  firstName: fn,
                  lastName: ln,
                  fullName: `${fn} ${ln}`.trim(),
                  address: newContactForm.address || "",
                  city: newContactForm.city || "",
                  zipcode: newContactForm.zipcode || "",
                  phone: newContactForm.phone || "",
                  id: Math.random().toString(36).substring(2, 11),
                  status: "Not checked",
                  notes: newContactForm.notes || "",
                  isExpanded: false,
                  checkedOnTPS: false,
                  checkedOnOTM: false,
                  checkedOnForebears: false,
                  checkedOnOrigin: false,
                  needAddressUpdate: false,
                  needPhoneUpdate: false,
                  territoryStatus: false,
                }

                try {
                  await loadDictionaryIfNeeded()
                  if (isPotentiallyFrench(created.lastName || created.fullName)) {
                    created.status = "Detected"
                  }
                } catch (e) {
                  console.warn('detection not available', e)
                }

                setContacts((prev) => [created, ...prev])
                try {
                  await persistContact(created)
                } catch (e) {
                  console.warn('failed to persist new contact', e)
                }

                setNewContactForm({ firstName: "", lastName: "", address: "", city: "", zipcode: "", phone: "", notes: "" })
                setIsAddContactOpen(false)
                toast.success('Contact added')
              }}>Create</Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Export State Dialog */}
        <Dialog open={isExportStateDialogOpen} onOpenChange={setIsExportStateDialogOpen}>
          <DialogContent className="sm:max-w-[425px]">
            <DialogHeader>
              <DialogTitle>Export to CSV</DialogTitle>
              <DialogDescription>
                Enter the state value to be added to all exported contacts. This will replace the Status and Notes columns.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-4 py-4">
              <div className="grid gap-2">
                <label htmlFor="state-value" className="text-sm font-medium">
                  State
                </label>
                <Input
                  id="state-value"
                  placeholder="e.g., CA, NY, TX..."
                  value={exportStateValue}
                  onChange={(e) => setExportStateValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && exportStateValue.trim()) {
                      exportPotentiallyFrenchToCSV(exportStateValue.trim())
                    }
                  }}
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setIsExportStateDialogOpen(false)
                  setExportStateValue("")
                }}
              >
                Cancel
              </Button>
              <Button
                onClick={() => {
                  const trimmedValue = exportStateValue.trim()
                  if (!trimmedValue) {
                    toast.error("Please enter a state value")
                    return
                  }
                  exportPotentiallyFrenchToCSV(trimmedValue)
                }}
                className="bg-green-600 hover:bg-green-700"
              >
                Export
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {uploadPreset ? (
          <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            <span className="flex-1">
              Uploading for ZIP <strong>{uploadPreset.zipcode}</strong>, pages <strong>{uploadPreset.pageStart}–{uploadPreset.pageEnd}</strong>. Choose the Excel and the range will be filled in.
            </span>
            <Button size="sm" onClick={() => fileInputRef.current?.click()}>Choose Excel</Button>
            <Button size="sm" variant="ghost" onClick={clearUploadPreset}>Dismiss</Button>
          </div>
        ) : null}

        {/* ── Upload & session row ── */}
        <ImportBar
          isLoading={isLoading}
          fileUploaded={fileUploaded}
          error={error}
          fileInputRef={fileInputRef}
          onFileUpload={handleFileUpload}
          onNewSession={startNewSession}
          showSubmitForReview={embedded}
          isSubmittingReview={isSendingReview}
          canSubmitForReview={contacts.length > 0}
          onSubmitForReview={sendForReview}
          packagesEnabled={Boolean(workspaceSlug)}
          canUpload={!workspaceSlug || isWorkspaceAdmin}
          onBrowsePackages={() => setPackageBrowserOpen(true)}
          ownActivePackages={activePackages.filter((item) => item.state === "in_progress" && (item.id === activePackageIdRef.current || !dismissedPackageNotifications.has(item.id)))}
          assignedPackages={activePackages.filter((item) => item.state === "assigned" && !dismissedPackageNotifications.has(item.id))}
          currentPackageId={activePackageIdRef.current}
          onOpenAssignedPackage={(packageId) => {
            const packageToOpen = activePackages.find((item) => item.id === packageId)
            if (packageToOpen?.state === "assigned") dismissPackageNotification(packageId)
            setPreferredPackageId(packageId)
            setPackageBrowserOpen(true)
          }}
          onDismissPackageNotification={dismissPackageNotification}
          instructionNotifications={instructionNotifications.filter((item) => !dismissedInstructionNotifications.has(`${item.id}:${item.revision}`))}
          onOpenInstructions={async (instructionId) => {
            const instruction = instructionNotifications.find((item) => item.id === instructionId && !dismissedInstructionNotifications.has(`${item.id}:${item.revision}`))
            if (instruction && workspaceSlug) {
              try {
                const response = await fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/instructions/views`, {
                  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instructionId, revision: instruction.revision }),
                })
                if (response.ok) dismissInstructionNotifications([instruction])
              } catch { /* The destination also records the view after it opens. */ }
            }
            if (workspaceSlug) window.location.assign(`/c/${encodeURIComponent(workspaceSlug)}/instructions?tab=custom&instruction=${instructionId}&revision=${instruction?.revision ?? ""}`)
          }}
          onDismissInstruction={(instruction) => {
            dismissInstructionNotifications([instruction])
            if (!workspaceSlug) return
            void fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/instructions/views`, {
              method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instructionId: instruction.id, revision: instruction.revision }),
            })
          }}
          adminInstructionNotifications={adminInstructionNotifications.filter((item) => !dismissedInstructionNotifications.has(`admin:${item.id}:${item.revision}`))}
          onOpenAdminInstruction={async (instruction) => {
            if (!workspaceSlug) return
            try {
              const response = await fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/admin-instructions/views`, {
                method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instructionId: instruction.id, revision: instruction.revision }),
              })
              if (response.ok) dismissInstructionNotifications([instruction], "admin:")
            } catch { /* The destination also records the view after it opens. */ }
            window.location.assign(`/c/${encodeURIComponent(workspaceSlug)}/instructions?tab=admin&instruction=${instruction.id}&revision=${instruction.revision}`)
          }}
          onDismissAdminInstruction={(instruction) => {
            dismissInstructionNotifications([instruction], "admin:")
            if (!workspaceSlug) return
            void fetch(`/api/c/${encodeURIComponent(workspaceSlug)}/admin-instructions/views`, {
              method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instructionId: instruction.id, revision: instruction.revision }),
            })
          }}
          onDismissError={() => setError(null)}
        />

        {/* ── Nothing open: Excels the viewer can claim ── */}
        {workspaceSlug && contacts.length === 0 && !draftSessionLoading && !draftEditBlocked && !isLoading && !pendingPackageUpload ? (
          <ClaimableExcels slug={workspaceSlug} onPick={(row) => setPackageOpenRequest({ row })} />
        ) : null}

        {/* ── Territory / General Notes ── */}
        {contacts.length > 0 && (
          <TerritoryNotes
            territoryZipcode={territoryZipcode}
            onZipcodeChange={setTerritoryZipcode}
            territoryPageRange={territoryPageRange}
            onPageRangeChange={setTerritoryPageRange}
            globalNotes={globalNotes}
            onNotesChange={setGlobalNotes}
            assignmentLocked={packageAssignmentLocked}
            teamHref={workspaceSlug ? `/c/${workspaceSlug}/team` : undefined}
          />
        )}

        {/* ── Statistics ── */}
        {contacts.length > 0 && (
          <StatsBar
            total={contacts.length}
            notChecked={notCheckedCount}
            potentiallyFrench={potentiallyFrenchCount}
            notFrench={notFrenchCount}
            detected={detectedCount}
          />
        )}

        {contacts.length > 0 && (
          <Card className="mb-4">
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle>Contacts</CardTitle>
                <CardDescription>Manage and view your contacts.</CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => chooseViewType("list")}
                      className={viewType === "list" ? "bg-muted" : ""}
                      aria-label="List view"
                    >
                      <LayoutList className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>List View (Ctrl+G)</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => chooseViewType("grid")}
                      className={viewType === "grid" ? "bg-muted" : ""}
                      aria-label="Gallery view"
                    >
                      <LayoutGrid className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Gallery View (Ctrl+G)</TooltipContent>
                </Tooltip>
              </div>
            </CardHeader>
            <CardContent>
              {hasScreening && <ScreeningTabs contacts={contacts} value={screeningFilter} onChange={setScreeningFilter} />}
              <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
                <div className="flex-1">
                  <Input
                    id="search-contacts"
                    type="search"
                    placeholder="Search contacts..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={scrollToRecentContact}
                        className="flex items-center gap-1"
                      >
                        <Clock className="h-4 w-4" />
                        <span className="hidden sm:inline">Recent</span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Jump to most recently interacted contact</TooltipContent>
                  </Tooltip>

                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setIsAddContactOpen(true)}
                        className="flex items-center gap-1"
                      >
                        <Plus className="h-4 w-4" />
                        <span className="hidden sm:inline">Add Contact</span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Add a new contact (Ctrl+J)</TooltipContent>
                  </Tooltip>
                  {/* Status filter tab switcher */}
                  <div className="flex gap-1 p-1 bg-gray-100 dark:bg-gray-800 rounded-xl flex-wrap">
                    {(["All", "Not checked", "Potentially French", "Not French", "Duplicate", "Detected"] as const).map((f) => (
                      <button
                        key={f}
                        onClick={() => setStatusFilter(f as any)}
                        className={`px-3 py-1 rounded-lg text-xs font-medium transition-all duration-200 whitespace-nowrap ${
                          statusFilter === f
                            ? "bg-indigo-600 text-white shadow-[0_0_14px_rgba(99,102,241,0.65)]"
                            : "text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300"
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="min-w-0">
                  {/* List View */}
                  {viewType === "list" && (
                    <ContactTable
                      contacts={filteredContacts}
                      selectedContacts={selectedContacts}
                      lastVerifiedId={lastVerifiedId}
                      onToggleSelectAll={toggleSelectAll}
                      onToggleSelection={toggleContactSelection}
                      onToggleBookmark={toggleBookmark}
                      onToggleExpanded={toggleContactExpanded}
                      onStatusChange={handleStatusChange}
                      onNotesChange={handleNotesChange}
                      onFieldChange={updateContactField}
                      onAddressUpdateChange={handleAddressUpdateChange}
                      onPhoneUpdateChange={handlePhoneUpdateChange}
                      onTerritoryStatusChange={handleTerritoryStatusChange}
                      onSearchForebears={searchOnForebears}
                      onCopyForebearsSurname={copyForebearsSurname}
                      onSearchOrigin={searchOrigin}
                      onSearchTPS={searchOnTruePeopleSearch}
                      activeOriginContactId={originLookup?.contactId}
                      colorByArea={colorByArea}
                      areaByZipcode={areaByZipcode}
                      areaOrder={areaOrder}
                    />
                  )}
                  {/* Grid View */}
                  {viewType === "grid" && (
                    <ContactGrid
                      contacts={filteredContacts}
                      selectedContacts={selectedContacts}
                      lastVerifiedId={lastVerifiedId}
                      onToggleSelection={toggleContactSelection}
                      onToggleBookmark={toggleBookmark}
                      onToggleExpanded={toggleContactExpanded}
                      onStatusChange={handleStatusChange}
                      onNotesChange={handleNotesChange}
                      onFieldChange={updateContactField}
                      onAddressUpdateChange={handleAddressUpdateChange}
                      onPhoneUpdateChange={handlePhoneUpdateChange}
                      onTerritoryStatusChange={handleTerritoryStatusChange}
                      onSearchForebears={searchOnForebears}
                      onCopyForebearsSurname={copyForebearsSurname}
                      onSearchOrigin={searchOrigin}
                      onSearchTPS={searchOnTruePeopleSearch}
                      activeOriginContactId={originLookup?.contactId}
                      colorByArea={colorByArea}
                      areaByZipcode={areaByZipcode}
                      areaOrder={areaOrder}
                    />
                  )}
              </div>
            </CardContent>
          </Card>
        )}
      </main>

      <ForebearsNotice notice={forebearsNotice} onDone={clearForebearsNotice} />

      <div className="container pointer-events-none fixed inset-x-0 bottom-0 z-50 mx-auto flex flex-col gap-3 px-10 pb-4 sm:pb-6">
        {originLookup && (
          <OriginBottomBar
            contactName={originLookup.contactName}
            surname={originLookup.surname}
            entry={originLookup.entry}
            loading={originLookup.loading}
            error={originLookup.error}
            progress={originLookup.progress}
            forebearsTab={originLookup.forebearsTab}
            batchActionsVisible={selectedContacts.length > 0}
            onRefresh={() => searchOrigin({ id: originLookup.contactId, lastName: originLookup.surname,
              fullName: originLookup.contactName }, true)}
            onOpenForebears={() => markForebearsChecked(originLookup.contactId)}
            onClose={() => { originLookupRequest.current += 1; setOriginLookup(null) }}
          />
        )}
        <BatchActionBar
          selectedCount={selectedContacts.length}
          onClearSelection={() => setSelectedContacts([])}
          onUpdateBatch={updateBatchStatus}
          onMarkAsNotFrenchName={() => void markSelectedAsNotFrenchName()}
          canMarkNotFrench={canMarkSelectedNotFrench}
          canEditDictionary={isPlatformAdmin}
          onAddToDictionary={() => void addSelectedToDictionary()}
          dictionaryBusy={dictionaryBusy}
        />
      </div>

      {/* ── Post-Submit New Session Dialog ── */}
      <Dialog open={isPostExportDialogOpen} onOpenChange={setIsPostExportDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Send className="h-5 w-5 text-green-500" />
              Submitted for review!
            </DialogTitle>
            <DialogDescription>
              Thank you for your submission. Start a new session when you are ready to import another Excel file.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3 pt-2">
            <Button
              onClick={() => {
                setIsPostExportDialogOpen(false)
                confirmNewSession()
              }}
              className="w-full bg-green-600 hover:bg-green-700 text-white"
            >
              <RefreshCw className="h-4 w-4 mr-2" />
              Start new session
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── User ID Login Dialog ── */}
      <Dialog open={isUserIdDialogOpen} onOpenChange={setIsUserIdDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserCircle className="h-5 w-5 text-blue-500" />
              {userId ? "Change your name" : "Welcome! Enter your name"}
            </DialogTitle>
            <DialogDescription>
              {userId
                ? "Update the name used to identify your submitted work."
                : "Enter your name or a unique ID. This will be attached to your work when you send it for review."}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4 py-2">
            <Input
              placeholder="e.g. Boris, Team-A, John-Smith"
              value={userIdInput}
              onChange={(e) => setUserIdInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const trimmed = userIdInput.trim()
                  if (!trimmed) return
                  const isFirstTime = !localStorage.getItem(storageKey("userId"))
                  localStorage.setItem(storageKey("userId"), trimmed)
                  setUserId(trimmed)
                  setIsUserIdDialogOpen(false)
                  setUserIdInput("")
                  toast.success(`Signed in as "${trimmed}"`)
                  if (isFirstTime) setTimeout(() => setShowOverviewPrompt(true), 400)
                }
              }}
              autoFocus
            />
            <Button
              onClick={() => {
                const trimmed = userIdInput.trim()
                if (!trimmed) return
                const isFirstTime = !localStorage.getItem(storageKey("userId"))
                localStorage.setItem(storageKey("userId"), trimmed)
                setUserId(trimmed)
                setIsUserIdDialogOpen(false)
                setUserIdInput("")
                toast.success(`Signed in as "${trimmed}"`)
                if (isFirstTime) setTimeout(() => setShowOverviewPrompt(true), 400)
              }}
              disabled={!userIdInput.trim()}
              className="w-full"
            >
              {userId ? "Update" : "Continue"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── First-visit Feature Overview prompt ── */}
      <Dialog open={showOverviewPrompt} onOpenChange={setShowOverviewPrompt}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-xl">
              👋 Welcome to Name Search!
            </DialogTitle>
            <DialogDescription className="text-sm text-gray-500 mt-1">
              It looks like this is your first time here. Would you like a quick tour of all the features before you get started?
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3 pt-2">
            <a
              href="/overview"
              onClick={() => setShowOverviewPrompt(false)}
              className="inline-flex items-center justify-center gap-2 w-full rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold px-4 py-2.5 transition-colors"
            >
              <BookOpen className="h-4 w-4" />
              Show me the Feature Overview
            </a>
            <Button
              variant="ghost"
              className="w-full text-gray-500 hover:text-gray-700"
              onClick={() => setShowOverviewPrompt(false)}
            >
              Skip for now — I'll explore on my own
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  )
}
