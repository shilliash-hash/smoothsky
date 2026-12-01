// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: fake }));
import { AIRPORT_DIRECTORY_COLUMNS, AIRPORT_DIRECTORY_SEARCH_LIMIT, searchAirportDirectory } from "./airport-directory";

beforeEach(() => vi.resetAllMocks());

describe("bounded airport directory search", () => {
  it("does not query the database below two characters", async () => {
    expect(await searchAirportDirectory("E")).toEqual([]);
    expect(fake.from).not.toHaveBeenCalled();
  });

  it("selects only directory fields and caps results at 25", async () => {
    const chain = {
      select: vi.fn(), or: vi.fn(), order: vi.fn(),
      limit: vi.fn().mockResolvedValue({ data: [], error: null }),
    };
    chain.select.mockReturnValue(chain);
    chain.or.mockReturnValue(chain);
    chain.order.mockReturnValue(chain);
    fake.from.mockReturnValue(chain);

    await searchAirportDirectory("EPWA");
    expect(fake.from).toHaveBeenCalledWith("airports");
    expect(chain.select).toHaveBeenCalledWith(AIRPORT_DIRECTORY_COLUMNS);
    expect(chain.limit).toHaveBeenCalledWith(AIRPORT_DIRECTORY_SEARCH_LIMIT);
    expect(AIRPORT_DIRECTORY_SEARCH_LIMIT).toBe(25);
  });
});
