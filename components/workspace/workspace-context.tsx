"use client"

import { createContext, useContext } from "react"

type WorkspaceRuntime = {
  slug: string
  authenticatedUserId?: number
  authenticatedDisplayName?: string
  canManagePackages?: boolean
  isPlatformAdmin?: boolean
  embedded?: boolean
}

const WorkspaceContext = createContext<WorkspaceRuntime | null>(null)

export function WorkspaceRuntimeProvider({
  slug,
  authenticatedUserId,
  authenticatedDisplayName,
  canManagePackages = false,
  isPlatformAdmin = false,
  embedded = true,
  children,
}: WorkspaceRuntime & { children: React.ReactNode }) {
  return (
    <WorkspaceContext.Provider value={{ slug, authenticatedUserId, authenticatedDisplayName, canManagePackages, isPlatformAdmin, embedded }}>
      {children}
    </WorkspaceContext.Provider>
  )
}

export function useWorkspaceRuntime() {
  return useContext(WorkspaceContext)
}
