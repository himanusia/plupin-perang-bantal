import { describe, expect, test } from "bun:test"
import { advance, brain, canHit, champions, COOLDOWN, COUNT_SECONDS, END_HOLD, fighter, FIGHT_MAX, LOG_HALF, newMatch, recordKo, REACH, REFEREE_RANGE, ROUNDS, seeded, spawnX, step, swing, swingTarget, takeHit, think, WOBBLE_MAX } from "./rules"

describe("fighters", () => {
	test("a pillow reaches in front, not behind", () => {
		const a = fighter("a", 0)
		const b = fighter("b", 1.2)
		a.face = 1
		expect(canHit(a, b)).toBe(true)
		a.face = -1
		expect(canHit(a, b)).toBe(false)
		b.x = REACH + 0.1
		a.face = 1
		expect(canHit(a, b)).toBe(false)
	})
	test("the referee's range covers the game's reach", () => {
		expect(REFEREE_RANGE).toBeGreaterThan(REACH)
	})
	test("walking alone never leaves the log", () => {
		const a = fighter("a", LOG_HALF - 0.5)
		for (let i = 0; i < 120; i += 1) step(a, { move: 1, block: false }, 1 / 60, false)
		expect(a.fallen).toBe(false)
		expect(a.x).toBeLessThan(LOG_HALF)
	})
	test("a knock near the end slides you into the mud", () => {
		const a = fighter("a", LOG_HALF - 0.3)
		takeHit(a, a.x - 1, "b", 0, false)
		let fell = null
		for (let i = 0; i < 60 && !fell; i += 1) fell = step(a, { move: 0, block: false }, 1 / 60, false)
		expect(fell).toBe("fell")
	})
	test("four clean hits topple you, blocking holds far longer", () => {
		const a = fighter("a", 0)
		a.face = -1
		let hits = 0
		while (!a.fallen && hits < 50) {
			takeHit(a, -1, "b", hits, false)
			hits += 1
		}
		expect(hits).toBe(Math.ceil(WOBBLE_MAX / 27))
		const c = fighter("c", 0)
		c.face = -1
		c.block = true
		let blocked = 0
		while (!c.fallen && blocked < 50) {
			expect(takeHit(c, -1, "b", blocked, false).blocked).toBe(true)
			blocked += 1
		}
		expect(blocked).toBeGreaterThan(hits * 2)
	})
	test("a block only covers the side you face", () => {
		const a = fighter("a", 0)
		a.face = 1
		a.block = true
		expect(takeHit(a, -1, "b", 0, false).blocked).toBe(false)
	})
	test("only a hit right after a missed swing is a counter", () => {
		const a = fighter("a", 0)
		swing(a, 0)
		expect(takeHit(a, 1, "b", 0.05, false).counter).toBe(false)
		a.whiffAt = 1
		expect(takeHit(a, 1, "b", 1.2, false).counter).toBe(true)
		expect(takeHit(a, 1, "b", 2, false).counter).toBe(false)
	})
	test("cooldown between swings", () => {
		const a = fighter("a", 0)
		expect(swing(a, 1)).toBe(true)
		expect(swing(a, 1 + COOLDOWN / 2)).toBe(false)
		expect(swing(a, 1 + COOLDOWN + 0.001)).toBe(true)
	})
	test("the nearest one in front takes the pillow", () => {
		const a = fighter("a", 0)
		a.face = 1
		expect(swingTarget(a, [fighter("b", 1.5), fighter("c", 0.9), fighter("d", -0.5)])?.id).toBe("c")
	})
	test("spawns are spread and on the log", () => {
		for (const n of [2, 3, 4]) {
			const xs = Array.from({ length: n }, (_, i) => spawnX(i, n))
			for (const x of xs) expect(Math.abs(x)).toBeLessThan(LOG_HALF - 0.5)
			for (let i = 1; i < n; i += 1) expect((xs[i] ?? 0) - (xs[i - 1] ?? 0)).toBeGreaterThan(REACH * 0.7)
		}
	})
})

describe("match", () => {
	test("count, fight, last one standing wins, three rounds then over", () => {
		const m = newMatch(["a", "b", "c"], 0)
		let now = COUNT_SECONDS
		expect(advance(m, now, ["a", "b", "c"], {}, false)).toEqual([{ kind: "fight" }])
		now += 5
		expect(recordKo(m, "b", "a")).toEqual({ kind: "ko", who: "b", by: "a" })
		recordKo(m, "c", null)
		expect(advance(m, now, ["a"], {}, false)).toEqual([{ kind: "roundWon", winner: "a" }])
		expect(m.scores.a).toBe(4)
		for (let round = 2; round <= ROUNDS; round += 1) {
			now += END_HOLD + 0.01
			expect(advance(m, now, ["a", "b", "c"], {}, false)).toEqual([{ kind: "round", round }])
			now += COUNT_SECONDS + 0.01
			advance(m, now, ["a", "b", "c"], {}, false)
			now += 1
			advance(m, now, ["b"], {}, false)
		}
		now += END_HOLD + 0.01
		expect(advance(m, now, [], {}, false)).toEqual([{ kind: "over", champions: ["b"] }])
		expect(champions(m)).toEqual(["b"])
	})
	test("a time-out goes to the steadiest", () => {
		const m = newMatch(["a", "b"], 0)
		advance(m, COUNT_SECONDS, ["a", "b"], {}, false)
		const events = advance(m, COUNT_SECONDS + FIGHT_MAX, ["a", "b"], { a: 50, b: 10 }, true)
		expect(events).toEqual([{ kind: "roundWon", winner: "b" }])
	})
	test("the oiled log is announced once", () => {
		const m = newMatch(["a", "b"], 0)
		advance(m, COUNT_SECONDS, ["a", "b"], {}, false)
		expect(advance(m, COUNT_SECONDS + 21, ["a", "b"], {}, false)).toEqual([{ kind: "slippery" }])
		expect(advance(m, COUNT_SECONDS + 22, ["a", "b"], {}, true)).toEqual([])
	})
})

describe("bots", () => {
	test("a bot walks up and swings, and a fight between bots ends", () => {
		const rand = seeded(7)
		const fs = [fighter("a", spawnX(0, 2)), fighter("b", spawnX(1, 2))]
		const minds = [brain(0.6), brain(0.6)]
		let now = 0
		let swings = 0
		while (!fs.some((f) => f.fallen) && now < 120) {
			now += 1 / 30
			fs.forEach((f, i) => {
				const mind = minds[i]
				if (!mind) return
				const input = think(f, mind, fs, now, rand)
				if (input.swing && swing(f, now)) swings += 1
				step(f, input, 1 / 30, false)
				if (f.swinging && now - f.swingAt >= 0.13) {
					f.swinging = false
					const t = swingTarget(f, fs)
					if (t) takeHit(t, f.x, f.id, now, false)
				}
			})
		}
		expect(swings).toBeGreaterThan(2)
		expect(fs.some((f) => f.fallen)).toBe(true)
		expect(now).toBeLessThan(60)
	})
})
