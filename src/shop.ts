import { connectPlayer, consume, getEntitlements, requestPurchase } from "@plupin/game-sdk"

/**
 * One consumable product, declared in plupin.json: a Konfeti pillow, good for one match. This is the
 * file to read for `consume`.
 *
 * The game never spends Sigma and never names a price: `requestPurchase` opens the platform's own
 * confirmation page, and how many the player holds is read back with `getEntitlements`, never taken
 * from the purchase result. When a match starts with the pillow switched on, the game takes one with
 * `consume(sku, { key })`; the key names that match, so a retry after a dropped connection never takes
 * two. It is cosmetic (confetti instead of feathers), so it changes nothing about who wins.
 */
export const KONFETI = "bantal-konfeti"
export const KONFETI_PRICE = 5

export type Stock = { status: "ok"; count: number } | { status: "signin_required" } | { status: "failed" }

export async function konfetiStock(): Promise<Stock> {
	const held = await getEntitlements()
	if (held.status === "signin_required") return { status: "signin_required" }
	if (held.status !== "ok") return { status: "failed" }
	const item = held.items.find((entry) => entry.sku === KONFETI)
	return { status: "ok", count: item?.quantity ?? 0 }
}

/** Must be called from a click: the confirmation opens in a window the browser would otherwise block. */
export async function buyKonfeti(): Promise<"bought" | "canceled" | "failed"> {
	const result = await requestPurchase(KONFETI)
	if (result.status === "canceled") return "canceled"
	if (result.status === "failed") return "failed"
	const stock = await konfetiStock()
	return stock.status === "ok" && stock.count > 0 ? "bought" : "failed"
}

/** Take one for this match. `matchKey` is stable for the match, so retrying is safe. */
export async function useKonfeti(matchKey: string): Promise<{ ok: boolean; remaining: number }> {
	const used = await consume(KONFETI, { key: matchKey })
	if (used.status === "ok") return { ok: true, remaining: used.remaining }
	return { ok: false, remaining: 0 }
}

/** One click on the platform's page, so the game may read what the player holds. */
export async function connect(): Promise<boolean> {
	return (await connectPlayer()).status === "connected"
}
