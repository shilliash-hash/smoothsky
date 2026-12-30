/** CR-34: presentation-only labels for raw ledger codes. Never changes stored data. */
export const ENTRY_TYPE_LABELS: Record<string, string> = {
  TICKET_REVENUE: "Ticket revenue", PASSENGER_TIP: "Passenger tip (soft landing)", FUEL_EXPENSE: "Fuel", FUEL_REFUND: "Fuel refund",
  AIRPORT_FEES: "Airport fees", HANDLING_FEES: "Handling fees", MAINTENANCE_RESERVE: "Maintenance reserve", MAINTENANCE: "Aircraft maintenance",
  LEASE_DEPOSIT: "Lease deposit", LEASE_DEPOSIT_REFUND: "Lease deposit refund", LEASE_PAYMENT: "Lease payment", LEASE_PAYMENT_REFUND: "Unused lease rent refund", LEASE_TERMINATION_FEE: "Lease termination fee",
  SPOT_RENTAL: "Single-flight rental", LEASE_INSURANCE: "Lessor hull insurance", AIRCRAFT_RETROFIT: "Winglets / avionics retrofit", RENTAL_DAMAGE: "Rental landing penalty", AIRCRAFT_PURCHASE: "Aircraft purchase", USED_AIRCRAFT_SALE: "Aircraft sale",
  FOB_SETUP: "FBO base setup", FOB_MODULE: "FBO module installation", FOB_UPKEEP: "FBO upkeep", HQ_RELOCATION: "HQ relocation", FOB_SALVAGE: "FBO decommission salvage", FOB_MODULE_UPGRADE: "FBO module upgrade (L2)", FBO_GUEST_REVENUE: "Guest MRO revenue", LEASE_RETURN_CONDITION: "Lessor return condition", AIRLIFT_BONUS: "Airlift bonus", HUB_DEV_BONUS: "Hub bonus", TYPE_RATING: "Type rating",
  PILOT_COMMISSION: "Pilot commission", PERSONAL_PAYOUT: "Personal flight payout", PILOT_FUNDING: "Pilot funding", PILOT_FUNDING_REFUND: "Pilot funding refund",
  STAKE_SALE: "Stake sale", STAKE_BUYBACK: "Stake buyback", DIVIDEND: "Dividend payout", INITIAL_GRANT: "Initial capital grant",
  CAREER_CONVERSION: "Career conversion", OWNER_PRIVATE_FUNDING: "Owner's private aircraft", FREELANCER_RESTART: "Freelancer fresh start", AIRLINE_EXIT: "Airline closed",
  RESTRUCTURE_ASSETS: "Restructuring asset recovery", RESTRUCTURE_GRANT: "Restructuring restart grant",
};
export const ACCOUNT_LABELS: Record<string, string> = {
  COMPANY_CASH: "Company Cash", FBO_REVENUE: "FBO Revenue", PASSENGER_REVENUE: "Passenger Revenue", AIRLIFT_REVENUE: "Airlift Bonus", HUB_DEV_REVENUE: "Hub Bonus", FUEL_EXPENSE: "Fuel Expense", AIRPORT_EXPENSE: "Airport Fees",
  HANDLING_EXPENSE: "Handling Fees", MAINTENANCE_EXPENSE: "Maintenance", FOB_EXPENSE: "FBO Upkeep", FOB_ASSET: "FBO Assets",
  RENTAL_EXPENSE: "Aircraft Rental", RENTAL_DEPOSIT_ASSET: "Rental Deposits", LESSOR_DEPOSITS: "Lessor Deposits", LESSOR_REVENUE: "Lessor Revenue",
  AIRCRAFT_ASSET: "Aircraft Assets", AIRCRAFT_ASSETS: "Aircraft Assets", TRAINING_EXPENSE: "Flight Training", CREW_EXPENSE: "Crew Payroll",
  PILOT_WALLET: "Pilot Wallet", INSURANCE_EXPENSE: "Hull Insurance", AIRCRAFT_UPGRADE: "Aircraft Upgrades", EQUITY: "Shareholder Equity", SYSTEM_TREASURY: "Central Treasury",
};
export function titleCaseCode(code: string): string {
  return code.split(/[_\s]+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}
export function entryTypeLabel(code: string | null | undefined): string {
  if (!code) return "";
  return ENTRY_TYPE_LABELS[code] ?? titleCaseCode(code);
}
/** CR-134: fuel for an owned or leased aircraft is paid before departure, not with the settlement; say so in the history. */
export function ledgerRowLabel(row: { entry_type: string; description: string | null }): string {
  if (row.entry_type === "FUEL_EXPENSE") {
    if (/^Fuel uplift\b/.test(row.description ?? "")) return "Fuel (paid at dispatch)";
    if (/^Ramp fuel adjustment\b/.test(row.description ?? "")) return "Fuel (added before take-off)";
  }
  return entryTypeLabel(row.entry_type);
}
export function accountLabel(code: string | null | undefined): string {
  if (!code) return "";
  return ACCOUNT_LABELS[code] ?? titleCaseCode(code);
}
/** Replaces a leading raw UPPER_SNAKE code before a dash (e.g. "TICKET_REVENUE – SK101") with its label. */
export function cleanLedgerDescription(text: string | null | undefined): string {
  if (!text) return "";
  return text.replace(/^([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(\s*[–—-]\s*)/, (_m, code: string, sep: string) => `${entryTypeLabel(code)}${sep}`);
}
