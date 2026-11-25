/**
 * Shapes mirroring the Sales team's external Google Sheet — NOT part of
 * Evently's own domain model (see lib/types.ts). Kept separate deliberately:
 * these are someone else's spreadsheet columns, not our schema, and they
 * can change without warning since the Sheet is manually maintained by
 * the Sales team.
 *
 * Field lists match the header rows as given by the Sales Manager
 * (2026-09-14). If they add/rename/reorder columns, parseSheetRows() in
 * lib/google-sheets.ts reads the live header row every fetch and maps by
 * name — reordering is safe; renaming a column Evently reads (Category,
 * ClientID, ClientName, etc.) is NOT, and will need a matching update here.
 */

export interface SheetServiceBooking {
  BookingID: string;
  ClientID: string;
  ServiceID: string;
  CustomPackageID: string;
  ServiceName: string;
  Category: string;
  Price: string;
  StartDate: string;
  EndDate: string;
  Status: string;
  Notes: string;
  CreatedBy: string;
  CreatedAt: string;
  UpdatedAt: string;
  DaysOfWeek: string;
  QuotationNumber: string;
  ConfirmationStatus: string;
  AgentEmail: string;
  ContactPersonName: string;
  ContactPersonEmail: string;
  OwnerEmail: string;
  Quantity: string;
  /** Free-text venue / location, added to the Sheet by the Sales team.
   *  Displayed in the event detail page and the KOTG bookings table. */
  LocationDetails: string;
  /** Logical event id from the upstream Magnet DB (added to the Sheet
   *  Nov 2026). Several bookings for the same event share this id, so
   *  it's the authoritative group key for "same event, multiple
   *  bookings" — see eventGroupKey in lib/kotg-projection.ts. Not
   *  populated on every row yet; the group key falls back to the
   *  display title for legacy bookings without one. Format observed:
   *  "KM-EVT-<UUID>". */
  EventID: string;
}

export interface SheetClient {
  ClientID: string;
  ClientName: string;
  CompanyName: string;
  ContactPerson: string;
  Email: string;
  Phone: string;
  Industry: string;
  Notes: string;
  Status: string;
  CreatedBy: string;
  CreatedAt: string;
  UpdatedAt: string;
  ContactsJSON: string;
}

/** One row from the Magnet DB "Events" tab — the logical event grouping
 *  that several ServiceBookings can hang off of via EventID. Added to
 *  the Sheet Nov 2026. Headers taken live from the tab. */
export interface SheetEvent {
  EventID: string;
  ClientID: string;
  EventName: string;
  LocationDetails: string;
  QuotationNumber: string;
  ContactPersonName: string;
  ContactPersonEmail: string;
  CreatedBy: string;
  CreatedAt: string;
  UpdatedAt: string;
}

export interface SheetCustomPackage {
  CustomPackageID: string;
  PackageName: string;
  ComponentsJSON: string;
  ComputedTotal: string;
  OverridePrice: string;
  FinalPrice: string;
  Notes: string;
  Status: string;
  CreatedBy: string;
  CreatedAt: string;
  UpdatedAt: string;
}

/** A KOTG service booking joined with its Clients-sheet record and,
 *  when the booking references one, its CustomPackages-sheet record
 *  and its Events-sheet record. */
export interface KotgBookingWithClient {
  booking: SheetServiceBooking;
  /** Null when the booking's ClientID doesn't match any row in Clients —
   *  surfaced rather than silently dropped, since that's a data-quality
   *  issue worth showing, not hiding. */
  client: SheetClient | null;
  /** Only populated when the booking has a non-empty CustomPackageID.
   *  Null both when the booking uses a standard service (no CustomPackageID
   *  at all — the common case) AND when the ID is set but doesn't match
   *  any row in CustomPackages (data-quality signal, same rule as client). */
  customPackage: SheetCustomPackage | null;
  /** The matched row from the Events tab, joined on EventID. Null when
   *  the booking has no EventID (the common case for legacy rows; see
   *  SheetServiceBooking.EventID) OR when its EventID doesn't resolve
   *  to any Events row (data-quality signal). */
  event: SheetEvent | null;
}
