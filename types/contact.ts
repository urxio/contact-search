export interface BaseContact {
  firstName: string
  lastName: string
  fullName: string
  address: string
  city: string
  zipcode: string
  phone: string
}

// Frozen label from an automated screening, attached when a released package is opened.
export interface ContactScreening {
  decision: "keep" | "review" | "low_priority"
  reason: string
  basis?: string | null
  flag?: "thin_evidence" | "mixed_evidence" | null
  origins: { country: string; sources: { url: string; title: string }[] }[]
}

export interface EnhancedContact extends BaseContact {
  id: string
  status: "Not checked" | "Potentially French" | "Not French" | "Duplicate" | "Detected"
  notes: string
  isExpanded: boolean
  checkedOnTPS: boolean
  checkedOnOTM: boolean
  checkedOnForebears: boolean
  checkedOnOrigin?: boolean
  needAddressUpdate: boolean
  needPhoneUpdate: boolean
  lastInteraction?: Date
  territoryStatus: boolean
  frenchNameMatched?: boolean
  nameFeedback?: "french" | "not-french"
  bookmarked?: boolean
  screening?: ContactScreening
}
