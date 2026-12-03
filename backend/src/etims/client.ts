import { AppError } from "../lib/errors.js";

/**
 * Talks to KRA's eTIMS API. Two ways in, same JSON bodies (KRA OSCU and VSCU Specification Documents v2.0):
 *  - OSCU: KRA hosts the unit (https://etims-api-sbx.kra.go.ke/etims-api or https://etims-api.kra.go.ke/etims-api); every body carries the
 *    communication key (cmcKey) that KRA returned when the device was activated.
 *  - VSCU: a KRA Java program running on the shop's own server (default http://localhost:8088); it holds the keys itself, so bodies carry none.
 */
export type Conn = { mode: "oscu" | "vscu"; baseUrl: string; tin: string; bhfId: string; cmcKey?: string | null };

const PATHS = {
  oscu: { init: "/selectInitOsdcInfo", codes: "/selectCodeList", saveItem: "/saveItem", saveSales: "/saveTrnsSalesOsdc", saveStockMaster: "/saveStockMaster", stockIO: "/insertStockIO" },
  vscu: { init: "/initializer/selectInitInfo", codes: "/code/selectCodes", saveItem: "/items/saveItems", saveSales: "/trnsSales/saveSales", saveStockMaster: "/stockMaster/saveStockMaster", stockIO: "/saveStockItems/saveStockItems" },
} as const;
export type Call = keyof (typeof PATHS)["oscu"];

export const OSCU_BASE = { sandbox: "https://etims-api-sbx.kra.go.ke/etims-api", live: "https://etims-api.kra.go.ke/etims-api" } as const;

/** KRA answered, but not with success (resultCd other than "000"), or could not be reached. */
export class EtimsError extends AppError {
  constructor(public resultCd: string, message: string) { super(502, message); }
}

type Reply = { resultCd: string; resultMsg?: string; resultDt?: string; data?: Record<string, unknown> | null };

export async function callKra(conn: Conn, call: Call, body: Record<string, unknown>, timeoutMs = 15_000): Promise<Reply> {
  const payload: Record<string, unknown> = { tin: conn.tin, bhfId: conn.bhfId, ...(conn.mode === "oscu" && conn.cmcKey ? { cmcKey: conn.cmcKey } : {}), ...body };
  let res: Response;
  try {
    res = await fetch(conn.baseUrl.replace(/\/+$/, "") + PATHS[conn.mode][call], {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new EtimsError("894", conn.mode === "vscu" ? "Could not reach the KRA VSCU program on the shop server. Check that it is running." : "Could not reach KRA. Check the internet connection and try again.");
  }
  let json: Reply;
  try { json = (await res.json()) as Reply; } catch { throw new EtimsError("999", `KRA sent an unreadable reply (HTTP ${res.status}).`); }
  if (typeof json?.resultCd !== "string") throw new EtimsError("999", "KRA sent an unexpected reply.");
  // 000 = success, 001 = nothing found (fine for lookups).
  if (json.resultCd !== "000" && json.resultCd !== "001") throw new EtimsError(json.resultCd, `KRA said: ${json.resultMsg ?? "error"} (${json.resultCd}).`);
  return json;
}
