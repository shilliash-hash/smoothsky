// CR-116: titles and short stories for world missions (the server freezes texts only for Local Ops). Display only:
// picked from the mission id, so every screen shows the same text and it never changes. No query, no stored data.
type Flavour = { title: string; story: string };
const f = (title: string, story: string): Flavour => ({ title, story });

export const MISSION_FLAVOURS: Record<string, Flavour[]> = {
  "CHARTER:GA_T1_T3": [
    f("Day trip with a deadline", "A family booked a birthday lunch and missed the only train. Light bags, high hopes."),
    f("Site inspection", "An architect has to see the roof before the builders close it tomorrow."),
    f("Island clinic rota", "The relief doctor is due on the other side and the ferry is cancelled."),
    f("Estate viewing", "Buyers want to see the property before the weekend auction."),
    f("Climbers' weekend", "A weather window opened in the mountains. Ropes and boots are already packed."),
    f("Local radio on tour", "A presenter and their recording kit have a live show tonight."),
    f("Exam day", "Students need to reach the examination centre before the doors close."),
    f("Winemaker's visit", "A buyer wants to taste the vintage before the rest of the market does."),
  ],
  "CHARTER:BIZJET_T4": [
    f("Roadshow leg", "The investors in the next city will not move the meeting. Keep it smooth and on time."),
    f("Summit delegation", "A small delegation must land before the opening session."),
    f("Team owner's matchday", "Kick-off is fixed and the owner intends to see it."),
    f("Product launch", "The founders and the prototype travel together. The press is already waiting."),
    f("Art fair preview", "Collectors want to be first through the doors."),
    f("Crew repositioning", "A yacht crew has to be aboard before the owner arrives."),
    f("Family office trip", "Discreet passengers, little luggage, no surprises."),
    f("Specialist consultation", "A professor is expected at a clinic that cannot wait until Monday."),
  ],
  "CHARTER:REGIONAL_T5": [
    f("Conference shuttle", "A company moves a whole department to its annual meeting."),
    f("Festival weekend", "A full cabin of festival-goers and more hats than hand luggage."),
    f("Project crew transfer", "Engineers and fitters change over at a remote construction site."),
    f("Cup tie travel", "The supporters' club filled every seat within an hour."),
    f("Cancelled flight rescue", "Another carrier dropped the service. These passengers still want to get there."),
    f("Pilgrimage group", "A parish group has planned this journey for a year."),
    f("Theatre company tour", "Cast, costumes and a nervous stage manager."),
    f("School exchange", "Two classes, their teachers and far too many snacks."),
  ],
  "CHARTER:MEDIUM_T6": [
    f("Holiday programme extra", "A tour operator sold more seats than it has aircraft."),
    f("National team travel", "Athletes, coaches and equipment leave for the championships."),
    f("Seasonal workforce", "Harvest crews head home after a long season."),
    f("Cruise turnaround", "Passengers must reach the ship before it sails."),
    f("Fan charter", "A sold-out stadium show and no seats left on scheduled flights."),
    f("Rotation for a field hospital", "A fresh medical staff takes over from a tired one."),
    f("Trade fair charter", "Exhibitors fly out together before the halls open."),
    f("Winter sun departure", "A full load of travellers who have been looking at the forecast for weeks."),
  ],
  "CHARTER:LONGHAUL_T7": [
    f("Intercontinental group tour", "A long-planned tour crosses the ocean in one go."),
    f("Games delegation", "A whole delegation travels to the other side of the world."),
    f("Repatriation flight", "Stranded travellers have been waiting days for a way home."),
    f("World tour transfer", "Orchestra, crew and road cases move to the next continent."),
    f("Peacekeeping rotation", "One contingent goes home once this one arrives."),
    f("Expo charter", "Exhibitors and staff head to the world exhibition."),
    f("Jubilee voyage", "An association celebrates its centenary abroad."),
    f("Seasonal long haul", "Scheduled seats are gone and the holiday will not wait."),
  ],
  MEDEVAC: [
    f("Organ on ice", "The transplant team is ready. The cold box has a limited life."),
    f("Rare blood units", "A patient needs a type the local bank does not hold."),
    f("Isotope delivery", "A short-lived isotope loses strength every hour on the ground."),
    f("Antitoxin request", "A hospital reports a case it has no stock to treat."),
    f("Neonatal equipment", "A maternity ward needs an incubator and supplies today."),
    f("Vaccine cold chain", "Temperature loggers are running. Delays spoil the batch."),
    f("Laboratory samples", "Specialists wait for samples that cannot sit overnight."),
    f("Burn unit supplies", "A burns centre is running low after a busy night."),
  ],
  "AOG:CARGO_T2_T3": [
    f("Parts for a grounded aircraft", "An operator is losing flights until this crate arrives."),
    f("Workshop rush order", "A production line waits for one machined component."),
    f("Fishing fleet spares", "Boats stay in harbour until the pump kit lands."),
    f("Print run for tomorrow", "Ballot papers and forms have to be on site by morning."),
    f("Server replacement", "A regional office is offline until the new hardware is racked."),
    f("Mine pump assembly", "Water is rising in the lower gallery."),
    f("Dairy plant controller", "Milk keeps arriving while the line stands still."),
    f("Broadcast gear", "A transmitter failed days before the big event."),
  ],
  "AOG:CARGO_T4_T5": [
    f("Line station resupply", "Wheels, brakes and spares for a station that ran out."),
    f("Automotive just-in-time", "A car plant stops the line if these parts are late."),
    f("Turbine blade set", "A power station runs at half output until the set arrives."),
    f("Drilling equipment", "The rig charges by the hour whether it drills or not."),
    f("Stage and lighting rig", "The tour's truck broke down. The show is still on."),
    f("Pharmaceutical pallets", "Pharmacies are running short across the region."),
    f("Rail signalling spares", "Trains queue while a junction waits for new units."),
    f("Water treatment pumps", "A town is on rationing until the pumps are fitted."),
  ],
  "AOG:CARGO_T6_T7": [
    f("Factory relocation", "Machinery moves in one lift to keep a contract alive."),
    f("Semiconductor tooling", "A fab waits for a tool that cannot travel by sea."),
    f("Wide-body engine change", "An airliner and its passengers are stuck until the engine gear arrives."),
    f("Oilfield heavy kit", "A blowout preventer assembly is needed on the far side."),
    f("Race season freight", "Cars, spares and garage equipment for the next round."),
    f("Satellite ground segment", "The launch date holds. The equipment must be there first."),
    f("Grid transformer parts", "A region runs on reduced power until repairs can start."),
    f("Peak season freight", "Warehouses are full at one end and empty at the other."),
  ],
};

/** Flavour text for a world mission; null for Local Ops (server text), crisis, relief and pre-CR-71 rows without a class. */
export function missionFlavour(m: { id: string; category: string; aircraft_class?: string | null; is_local?: boolean; is_crisis?: boolean }): Flavour | null {
  if (m.is_local || m.is_crisis || !m.aircraft_class) return null;
  const list = MISSION_FLAVOURS[m.category === "MEDEVAC" ? "MEDEVAC" : `${m.category}:${m.aircraft_class}`];
  if (!list) return null;
  let h = 2166136261;
  for (let i = 0; i < m.id.length; i++) h = Math.imul(h ^ m.id.charCodeAt(i), 16777619);
  return list[(h >>> 0) % list.length] ?? null;
}
