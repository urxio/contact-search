"use client"

import React from "react"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  Clock, StickyNote, AlertCircleIcon, Phone, MapPin, Globe, Copy, Search, Sparkles,
  CheckCircle2, XCircle, RefreshCw, CircleSlash, Bookmark,
} from "lucide-react"
import { ScreeningBadge, ScreeningReason } from "@/components/home/ScreeningView"
import type { EnhancedContact, BaseContact } from "@/types/contact"
import { areaColorClass } from "@/lib/area-colors"

interface ContactGridProps {
  contacts: EnhancedContact[]
  selectedContacts: string[]
  lastVerifiedId: string | null
  onToggleSelection: (id: string) => void
  onToggleBookmark: (id: string) => void
  onToggleExpanded: (id: string) => void
  onStatusChange: (id: string, status: EnhancedContact["status"]) => void
  onNotesChange: (id: string, notes: string) => void
  onFieldChange: (id: string, field: keyof BaseContact, value: string) => void
  onAddressUpdateChange: (id: string, v: boolean) => void
  onPhoneUpdateChange: (id: string, v: boolean) => void
  onTerritoryStatusChange: (id: string, v: boolean) => void
  onSearchForebears: (contact: EnhancedContact) => void
  onCopyForebearsSurname: (contact: EnhancedContact) => void
  onSearchOrigin: (contact: EnhancedContact) => void
  onSearchTPS: (contact: EnhancedContact) => void
  activeOriginContactId?: string | null
  colorByArea?: boolean
  areaByZipcode?: Map<string, string>
  areaOrder?: string[]
}

function getStatusIcon(status: EnhancedContact["status"]) {
  switch (status) {
    case "Potentially French": return <CheckCircle2 className="h-4 w-4 text-green-500" />
    case "Not checked":        return <XCircle className="h-4 w-4 text-blue-500" />
    case "Duplicate":          return <RefreshCw className="h-4 w-4 text-amber-500" />
    case "Not French":         return <CircleSlash className="h-4 w-4 text-red-500" />
    default:                   return null
  }
}

function getStatusColor(status: EnhancedContact["status"]) {
  switch (status) {
    case "Potentially French": return "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300"
    case "Duplicate":          return "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
    case "Not checked":        return "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300"
    default:                   return "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300"
  }
}

export function ContactGrid({
  contacts,
  selectedContacts,
  lastVerifiedId,
  onToggleSelection,
  onToggleBookmark,
  onToggleExpanded,
  onStatusChange,
  onNotesChange,
  onFieldChange,
  onAddressUpdateChange,
  onPhoneUpdateChange,
  onTerritoryStatusChange,
  onSearchForebears,
  onCopyForebearsSurname,
  onSearchOrigin,
  onSearchTPS,
  activeOriginContactId = null,
  colorByArea = false,
  areaByZipcode = new Map(),
  areaOrder = [],
}: ContactGridProps) {
  const selectedSet = React.useMemo(() => new Set(selectedContacts), [selectedContacts])
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      {contacts.map((contact) => {
        const area = areaByZipcode.get(contact.zipcode.trim())
        return (
          <ContactGridCard
            key={contact.id}
            contact={contact}
            isSelected={selectedSet.has(contact.id)}
            isLastVerified={contact.id === lastVerifiedId}
            isActiveOrigin={contact.id === activeOriginContactId}
            area={colorByArea ? area : undefined}
            areaClass={colorByArea ? areaColorClass(area, areaOrder) : null}
            onToggleSelection={onToggleSelection}
            onToggleBookmark={onToggleBookmark}
            onToggleExpanded={onToggleExpanded}
            onStatusChange={onStatusChange}
            onNotesChange={onNotesChange}
            onFieldChange={onFieldChange}
            onAddressUpdateChange={onAddressUpdateChange}
            onPhoneUpdateChange={onPhoneUpdateChange}
            onTerritoryStatusChange={onTerritoryStatusChange}
            onSearchForebears={onSearchForebears}
            onCopyForebearsSurname={onCopyForebearsSurname}
            onSearchOrigin={onSearchOrigin}
            onSearchTPS={onSearchTPS}
          />
        )
      })}
    </div>
  )
}

type ContactGridCardProps = Pick<ContactGridProps,
  | "onToggleSelection" | "onToggleBookmark" | "onToggleExpanded" | "onStatusChange" | "onNotesChange" | "onFieldChange"
  | "onAddressUpdateChange" | "onPhoneUpdateChange" | "onTerritoryStatusChange" | "onSearchForebears"
  | "onCopyForebearsSurname" | "onSearchOrigin" | "onSearchTPS"
> & {
  contact: EnhancedContact
  isSelected: boolean
  isLastVerified: boolean
  isActiveOrigin: boolean
  area?: string
  areaClass: string | null
}

// Memoized so editing one contact only re-renders that card.
const ContactGridCard = React.memo(function ContactGridCard({
  contact,
  isSelected,
  isLastVerified,
  isActiveOrigin,
  area,
  areaClass,
  onToggleSelection,
  onToggleBookmark,
  onToggleExpanded,
  onStatusChange,
  onNotesChange,
  onFieldChange,
  onAddressUpdateChange,
  onPhoneUpdateChange,
  onTerritoryStatusChange,
  onSearchForebears,
  onCopyForebearsSurname,
  onSearchOrigin,
  onSearchTPS,
}: ContactGridCardProps) {
  return (
    <Card
      key={contact.id}
      id={`contact-row-${contact.id}`}
      className={`overflow-hidden cursor-pointer ${areaClass ?? ""} ${isLastVerified ? "border-l-4 border-l-green-500" : ""} ${isActiveOrigin ? "ring-2 ring-indigo-500" : ""}`}
      onClick={() => onToggleExpanded(contact.id)}
    >
      {contact.bookmarked && (
        <div className="flex items-center gap-1.5 border-b border-amber-300 bg-amber-100 px-4 py-1 text-xs font-semibold text-amber-900 dark:border-amber-700 dark:bg-amber-900/40 dark:text-amber-200">
          <Bookmark className="h-3 w-3 fill-current" />
          You stopped here
        </div>
      )}
      <CardHeader className="pb-2">
        <div className="flex justify-between items-start">
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <Checkbox
                checked={isSelected}
                onCheckedChange={() => onToggleSelection(contact.id)}
                onClick={(e) => e.stopPropagation()}
              />
              <CardTitle className="text-base">{contact.fullName}</CardTitle>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button" variant="ghost" size="icon"
                    disabled={!contact.lastName?.trim()}
                    onClick={(e) => { e.stopPropagation(); onCopyForebearsSurname(contact) }}
                    aria-label={`Copy surname ${contact.lastName?.trim() || ""}`.trim()}
                    className="h-5 w-5 shrink-0 text-muted-foreground hover:text-foreground"
                  >
                    <Copy className="h-3 w-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{contact.lastName?.trim() ? "Copy surname" : "A last name is required"}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button" variant="ghost" size="icon"
                    onClick={(e) => { e.stopPropagation(); onToggleBookmark(contact.id) }}
                    aria-label={contact.bookmarked ? "Remove bookmark" : "Bookmark where I stopped"}
                    aria-pressed={Boolean(contact.bookmarked)}
                    className={`h-5 w-5 shrink-0 ${contact.bookmarked ? "text-amber-500 hover:text-amber-600" : "text-muted-foreground hover:text-foreground"}`}
                  >
                    <Bookmark className={`h-3 w-3 ${contact.bookmarked ? "fill-current" : ""}`} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{contact.bookmarked ? "Remove bookmark" : "Bookmark where I stopped"}</TooltipContent>
              </Tooltip>
            </div>
            {area && (
              <span className="mt-1 inline-block rounded-full border border-current/10 px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                {area}
              </span>
            )}
            <CardDescription className="mt-1">{contact.address}</CardDescription>
            {contact.screening && <div className="mt-1.5"><ScreeningBadge screening={contact.screening} /></div>}
          </div>
          <Badge className={getStatusColor(contact.status)}>
            <div className="flex items-center gap-1">
              {getStatusIcon(contact.status)}
              <span>{contact.status}</span>
            </div>
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="pb-2 pt-0">
        <div className="text-sm space-y-1">
          <div className="flex items-center gap-2">
            <MapPin className="h-3.5 w-3.5 text-muted-foreground" />
            <span>{contact.city}, {contact.zipcode}</span>
          </div>
          {contact.phone && (
            <div className="flex items-center gap-2">
              <Phone className="h-3.5 w-3.5 text-muted-foreground" />
              <span>{contact.phone}</span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-1 mt-2">
          {isLastVerified && (
            <Badge variant="outline" className="bg-green-50 text-green-700 dark:bg-green-900/20 dark:text-green-400 border-green-200">
              <Clock className="h-3 w-3 mr-1" /> Last verified
            </Badge>
          )}
          {contact.notes && contact.notes.trim() !== "" && (
            <Badge variant="outline" className="bg-blue-50 text-blue-700 dark:bg-blue-900/20 dark:text-blue-400 border-blue-200">
              <StickyNote className="h-3 w-3 mr-1" /> Has notes
            </Badge>
          )}
          {contact.needAddressUpdate && (
            <Badge variant="outline" className="bg-amber-50 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400 border-amber-200">
              <AlertCircleIcon className="h-3 w-3 mr-1" /> Address update
            </Badge>
          )}
          {contact.needPhoneUpdate && (
            <Badge variant="outline" className="bg-amber-50 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400 border-amber-200">
              <Phone className="h-3 w-3 mr-1" /> Phone update
            </Badge>
          )}
          {contact.territoryStatus && (
            <Badge variant="outline" className="bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-400 border-red-200">
              <MapPin className="h-3 w-3 mr-1" /> Different territory
            </Badge>
          )}
        </div>
      </CardContent>

      <CardFooter className="flex justify-between pt-2">
        <Button
          variant="ghost" size="sm"
          onClick={(e) => { e.stopPropagation(); onToggleExpanded(contact.id) }}
          className="hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          {contact.isExpanded ? "Less" : "More"}
        </Button>
        <div className="flex gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline" size="icon"
                disabled={!contact.lastName?.trim()}
                onClick={(e) => { e.stopPropagation(); onSearchForebears(contact) }}
                aria-label={`Search ${contact.lastName?.trim() || "surname"} on Forebears`}
                className={contact.checkedOnForebears
                  ? "border-green-300 bg-green-100 text-green-700 hover:bg-green-200 hover:text-green-800 dark:border-green-700 dark:bg-green-900/40 dark:text-green-300 dark:hover:bg-green-900/60"
                  : "bg-blue-50 hover:bg-blue-100 dark:bg-blue-900/20"}
              >
                <Globe className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{contact.lastName?.trim() ? "Search surname on Forebears" : "A last name is required"}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline" size="icon"
                disabled={!contact.lastName?.trim()}
                onClick={(e) => { e.stopPropagation(); onSearchOrigin(contact) }}
                aria-label={`Research ${contact.lastName?.trim() || "surname"} with Luna`}
                className={contact.checkedOnOrigin
                  ? "border-green-300 bg-green-100 text-green-700 hover:bg-green-200 hover:text-green-800 dark:border-green-700 dark:bg-green-900/40 dark:text-green-300 dark:hover:bg-green-900/60"
                  : "bg-blue-50 hover:bg-blue-100 dark:bg-blue-900/20"}
              >
                <Sparkles className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{contact.lastName?.trim() ? "Research surname origin with Luna" : "A last name is required"}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={contact.checkedOnTPS ? "secondary" : "outline"} size="icon"
                onClick={(e) => { e.stopPropagation(); onSearchTPS(contact) }}
                className={contact.checkedOnTPS
                  ? "bg-green-100 text-green-700 border-green-300 hover:bg-green-200 dark:bg-green-900/30 dark:text-green-400"
                  : "bg-blue-50 hover:bg-blue-100 dark:bg-blue-900/20"}
              >
                <Search className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Search on TruePeopleSearch</TooltipContent>
          </Tooltip>
        </div>
      </CardFooter>

      {contact.isExpanded && (
        <div className="p-4 bg-muted/30 border-t" onClick={(e) => e.stopPropagation()}>
          <ScreeningReason screening={contact.screening} />
          <div className="grid grid-cols-1 gap-4">
            <div>
              <h3 className="text-sm font-medium mb-2">Contact Details</h3>
              <div className="space-y-3 text-sm">
                {(["firstName", "lastName", "address", "city", "zipcode", "phone"] as (keyof BaseContact)[]).map((field) => (
                  <div key={field} className="grid grid-cols-3 items-center gap-2">
                    <span className="font-medium">{field === "firstName" ? "First Name" : field === "lastName" ? "Last Name" : field.charAt(0).toUpperCase() + field.slice(1)}:</span>
                    <Input
                      value={contact[field] as string}
                      onChange={(e) => onFieldChange(contact.id, field, e.target.value)}
                      className="col-span-2 h-8"
                    />
                  </div>
                ))}
              </div>
            </div>
            <div>
              <h3 className="text-sm font-medium mb-2">Notes & Status</h3>
              <Textarea
                placeholder="Add notes about this contact..."
                value={contact.notes}
                onChange={(e) => onNotesChange(contact.id, e.target.value)}
                className="mb-2 min-h-[80px]"
              />
              <div className="flex items-center space-x-4 mb-2">
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    id={`address-update-grid-${contact.id}`}
                    checked={contact.needAddressUpdate}
                    onCheckedChange={(checked) => onAddressUpdateChange(contact.id, !!checked)}
                  />
                  Address updated
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    id={`phone-update-grid-${contact.id}`}
                    checked={contact.needPhoneUpdate}
                    onCheckedChange={(checked) => onPhoneUpdateChange(contact.id, !!checked)}
                  />
                  Phone updated
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    id={`territory-status-grid-${contact.id}`}
                    checked={contact.territoryStatus}
                    onCheckedChange={(checked) => onTerritoryStatusChange(contact.id, !!checked)}
                  />
                  Different territory
                </label>
              </div>
              <Select
                value={contact.status}
                onValueChange={(value) => onStatusChange(contact.id, value as EnhancedContact["status"])}
              >
                <SelectTrigger className="w-full rounded-full">
                  <SelectValue placeholder={contact.status} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Not checked">Not checked</SelectItem>
                  <SelectItem value="Potentially French">Potentially French</SelectItem>
                  <SelectItem value="Detected">Detected</SelectItem>
                  <SelectItem value="Duplicate">Duplicate</SelectItem>
                  <SelectItem value="Not French">Not French</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
      )}
    </Card>
  )
})
