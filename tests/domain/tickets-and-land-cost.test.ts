import { describe, expect, it } from "vitest";
import { matchesDirectionalSector } from "../../src/domain/aliases.js";
import { evaluatePackageVsTicket } from "../../src/domain/land-cost.js";
import { filterAndRankGroupTickets } from "../../src/site/tickets.js";

describe("Spec 0004: Group Air Tickets & DIY Land-Cost Arbitrage", () => {
  it("anchors directional sectors so JED-LHE never matches LHE-JED (covers: AC-1)", () => {
    expect(matchesDirectionalSector("LHE", "JED", "LHE-JED")).toBe(true);
    expect(matchesDirectionalSector("JED", "LHE", "LHE-JED")).toBe(false);
    expect(matchesDirectionalSector("Islamabad", "Madinah", "pindi-med")).toBe(true);
  });

  it("filters group tickets by directional sector, Adult/Child fares, seats, and near-misses (covers: AC-1, AC-2)", () => {
    const records = [
      {
        id: "t-1",
        airline: "Saudia",
        airline_code: "SV",
        origin: "LHE",
        destination: "JED",
        departure_date: "2026-12-05",
        return_date: "2026-12-25",
        available_seats: 7,
        adult_fare: 185000,
        child_fare: 175000,
        infant_fare: null,
        baggage_weight: "30+7 KG",
        meal: true,
      },
      {
        id: "t-2",
        airline: "Saudia",
        airline_code: "SV",
        origin: "LHE",
        destination: "JED",
        departure_date: "2026-12-06",
        return_date: "2026-12-26",
        available_seats: 1,
        adult_fare: 170000,
        child_fare: 160000,
        infant_fare: null,
      },
      {
        id: "t-3",
        airline: "Saudia",
        airline_code: "SV",
        origin: "JED",
        destination: "LHE",
        departure_date: "2026-12-05",
        available_seats: 10,
        adult_fare: 90000,
      },
    ];

    const out = filterAndRankGroupTickets(
      records,
      {
        sector: "LHE-JED",
        airline: "saudia",
        adults: 2,
        children: 1,
        infants: 1,
        markupPkr: 5000,
      },
      3000,
    );

    expect(out.matchedCount).toBe(1);
    expect(out.matches[0]?.ticketId).toBe("t-1");
    expect(out.matches[0]?.retailAdultPkr).toBe(190000);
    expect(out.matches[0]?.retailChildPkr).toBe(180000);
    expect(out.matches[0]?.infantFareStatus).toBe("on_request");
    expect(out.matches[0]?.familyTotalRetailPkr).toBe(2 * 190000 + 180000);

    // t-2 should be surfaced as a near-miss due to seat shortage; t-3 (JED-LHE) excluded
    expect(out.nearMisses).toHaveLength(1);
    expect(out.nearMisses[0]?.ticketId).toBe("t-2");
    expect(out.nearMisses[0]?.reasons[0]).toContain("Only 1 seat(s) left");
  });

  it("evaluates Full Package vs Group Ticket + Land Package savings accurately (covers: AC-3)", () => {
    const implied = evaluatePackageVsTicket({
      fullPackageName: "21 Days Economy SV",
      fullPackageNetPerAdultPkr: 250000,
      groupTicketNetPerAdultPkr: 175000,
      adults: 2,
    });
    expect(implied.impliedLandCostPerAdultPkr).toBe(75000);
    expect(implied.recommendation).toBe("implied_land_only");

    const fullCheaper = evaluatePackageVsTicket({
      fullPackageName: "21 Days Economy SV",
      fullPackageNetPerAdultPkr: 250000,
      groupTicketNetPerAdultPkr: 175000,
      landPackageNetPerAdultPkr: 95000,
      adults: 2,
    });
    expect(fullCheaper.recommendation).toBe("full_package_cheaper");
    expect(fullCheaper.savingsPerAdultWithFullPackagePkr).toBe(20000);
    expect(fullCheaper.totalSavingsWithFullPackagePkr).toBe(40000);
  });
});
