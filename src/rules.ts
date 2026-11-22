/**
 * The rules of the pillow fight, as pure functions: time comes in as `now` (seconds), chance from a
 * seeded generator. Nothing here draws, plays a sound or touches the room.
 *
 * Who decides what: a player's own fighter (where it stands, how much it wobbles, whether it fell) is
 * simulated by that player's page. Whether a swing *hit* is not: online, the page only claims it and the
 * room's referee answers (see net.ts). Offline, bots are judged by the same `canHit` the claim is
 * checked against.
 */

/** Half the length of the bamboo log, in metres. Past this you are in the mud. */
export const LOG_HALF = 4.2
/** How far a pillow reaches, measured between two fighters' feet. */
export const REACH = 1.75
/** The referee's range in plupin.json: a little slack over REACH, because poses arrive late. */
export const REFEREE_RANGE = 2.6
/** Seconds between two swings. The referee's cooldown is a bit shorter, for the same reason. */
export const COOLDOWN = 0.45
/** Seconds from pressing to the pillow landing: the wind-up the other side can read and block. */
export const WINDUP = 0.13
export const MOVE_SPEED = 3.1
export const WOBBLE_MAX = 100
export const WOBBLE_HIT = 27
export const WOBBLE_BLOCKED = 8
/** A swing that lands on someone whose own swing just hit air knocks harder: punishing a whiff pays. */
export const WOBBLE_COUNTER = 12
/** Seconds after a missed swing in which a hit counts as a counter. */
export const COUNTER_WINDOW = 0.45
export const ROUNDS = 3
export const COUNT_SECONDS = 3
export const FIGHT_MAX = 40
/** After this many seconds of a round the log gets oiled: wobble drains slower, knocks slide further. */
export const SLIPPERY_AT = 20
export const END_HOLD = 3.4
export const WIN_POINTS = 3
export const KO_POINTS = 1

export interface Fighter {
	id: string
	x: number
	/** Knock-back velocity, separate from walking, so a hit slides you even while you hold still. */
	vx: number
	face: 1 | -1
	wobble: number
	block: boolean
	fallen: boolean
	/** When the last swing started, or -Infinity. */
	swingAt: number
	/** True between pressing and the pillow landing. */
	swinging: boolean
	lastHitBy: string | null
	lastHitAt: number
	/** When this fighter's last swing hit nothing: the opening a counter punishes. */
	whiffAt: number
}

export function fighter(id: string, x: number): Fighter {
	return { id, x, vx: 0, face: x > 0 ? -1 : 1, wobble: 0, block: false, fallen: false, swingAt: Number.NEGATIVE_INFINITY, swinging: false, lastHitBy: null, lastHitAt: Number.NEGATIVE_INFINITY, whiffAt: Number.NEGATIVE_INFINITY }
}

/** Where fighter `index` of `count` starts: spread along the log, never at its ends. */
export function spawnX(index: number, count: number): number {
	if (count <= 1) return 0
	const span = Math.min(LOG_HALF * 1.5, 1.4 * (count - 1) + 0.6)
	return -span / 2 + (span * index) / (count - 1)
}

/** Turn to the nearest fighter still standing. */
export function faceNearest(self: Fighter, others: readonly Fighter[]) {
	let best: Fighter | null = null
	for (const other of others) {
		if (other.id === self.id || other.fallen) continue
		if (!best || Math.abs(other.x - self.x) < Math.abs(best.x - self.x)) best = other
	}
	if (best && Math.abs(best.x - self.x) > 0.05) self.face = best.x > self.x ? 1 : -1
	return best
}

export interface Input {
	move: -1 | 0 | 1
	block: boolean
}

/** One tick of a fighter's own body: walking, sliding, wobble draining, falling off an end. */
export function step(self: Fighter, input: Input, dt: number, slippery: boolean): "fell" | null {
	if (self.fallen) return null
	self.block = input.block && !self.swinging
	const shaky = self.wobble > 70 ? 0.55 : 1
	const speed = self.block ? 0 : MOVE_SPEED * shaky
	let walk = input.move * speed * dt
	// Walking never takes you off the log by itself: only a knock does.
	const edge = LOG_HALF - 0.25
	if (self.x + walk > edge) walk = Math.max(0, edge - self.x)
	if (self.x + walk < -edge) walk = Math.min(0, -edge - self.x)
	self.x += walk + self.vx * dt
	self.vx *= Math.exp(-(slippery ? 2.6 : 6) * dt)
	self.wobble = Math.max(0, self.wobble - (slippery ? 5 : 15) * dt)
	if (Math.abs(self.x) > LOG_HALF) return fall(self)
	return null
}

function fall(self: Fighter): "fell" {
	self.fallen = true
	self.block = false
	self.swinging = false
	return "fell"
}

export function canSwing(self: Fighter, now: number): boolean {
	return !self.fallen && now - self.swingAt >= COOLDOWN
}

/** Start a swing. The hit is resolved `WINDUP` seconds later with `swingTarget`. */
export function swing(self: Fighter, now: number): boolean {
	if (!canSwing(self, now)) return false
	self.swingAt = now
	self.swinging = true
	self.block = false
	return true
}

/** The same geometry the referee checks, plus facing: a pillow behind your back hits nobody. */
export function canHit(attacker: Fighter, target: Fighter): boolean {
	if (target.fallen || attacker.fallen || target.id === attacker.id) return false
	const dx = target.x - attacker.x
	return Math.abs(dx) <= REACH && (Math.abs(dx) < 0.2 || Math.sign(dx) === attacker.face)
}

/** The nearest fighter the pillow would land on, or null for a swing at the air. */
export function swingTarget(attacker: Fighter, others: readonly Fighter[]): Fighter | null {
	let best: Fighter | null = null
	for (const other of others) if (canHit(attacker, other) && (!best || Math.abs(other.x - attacker.x) < Math.abs(best.x - attacker.x))) best = other
	return best
}

export interface HitResult {
	blocked: boolean
	counter: boolean
	fell: boolean
}

/** A pillow landed on `target`, swung from `fromX`. Only the target's own page calls this for itself. */
export function takeHit(target: Fighter, fromX: number, by: string, now: number, slippery: boolean): HitResult {
	if (target.fallen) return { blocked: false, counter: false, fell: false }
	const dir = target.x === fromX ? (target.face === 1 ? -1 : 1) : Math.sign(target.x - fromX)
	const blocked = target.block && Math.sign(fromX - target.x) === target.face
	const counter = !blocked && now - target.whiffAt < COUNTER_WINDOW
	target.wobble += blocked ? WOBBLE_BLOCKED : WOBBLE_HIT + (counter ? WOBBLE_COUNTER : 0)
	target.vx += dir * (blocked ? 1.6 : counter ? 6 : 4.6) * (slippery ? 1.3 : 1)
	target.lastHitBy = by
	target.lastHitAt = now
	if (target.wobble >= WOBBLE_MAX) {
		target.wobble = WOBBLE_MAX
		fall(target)
		return { blocked, counter, fell: true }
	}
	return { blocked, counter, fell: false }
}

/** Who gets the knock-out: the last pillow within three seconds, or nobody (a slip). */
export function koCredit(fallen: Fighter, now: number): string | null {
	return fallen.lastHitBy && now - fallen.lastHitAt < 3 ? fallen.lastHitBy : null
}

// ---- the match ----

export type Phase = "count" | "fight" | "end" | "over"

export interface Match {
	round: number
	phase: Phase
	/** When the current phase started (seconds, on the clock of whoever runs the match). */
	since: number
	roster: string[]
	scores: Record<string, number>
	kos: Record<string, number>
	wins: Record<string, number>
	roundWinner: string | null
}

export type MatchEvent =
	| { kind: "round"; round: number }
	| { kind: "fight" }
	| { kind: "slippery" }
	| { kind: "ko"; who: string; by: string | null }
	| { kind: "roundWon"; winner: string | null }
	| { kind: "over"; champions: string[] }

export function newMatch(roster: readonly string[], now: number): Match {
	const zero = Object.fromEntries(roster.map((id) => [id, 0]))
	return { round: 1, phase: "count", since: now, roster: [...roster], scores: { ...zero }, kos: { ...zero }, wins: { ...zero }, roundWinner: null }
}

export const slipperyAt = (match: Match, now: number) => match.phase === "fight" && now - match.since >= SLIPPERY_AT

/** Seconds left in this phase, for the clock on screen. */
export function phaseLeft(match: Match, now: number): number {
	const length = match.phase === "count" ? COUNT_SECONDS : match.phase === "fight" ? FIGHT_MAX : match.phase === "end" ? END_HOLD : 0
	return Math.max(0, length - (now - match.since))
}

/** Record a knock-out. Idempotent per round: a fighter falls once. */
export function recordKo(match: Match, who: string, by: string | null): MatchEvent | null {
	if (match.phase !== "fight") return null
	if (by && by !== who && by in match.scores) {
		match.scores[by] = (match.scores[by] ?? 0) + KO_POINTS
		match.kos[by] = (match.kos[by] ?? 0) + 1
	}
	return { kind: "ko", who, by }
}

/**
 * Move the match on. `standing` is who is still on the log; `wobble` breaks a time-out (the steadiest
 * fighter wins it). Returns what happened, for the screen.
 */
export function advance(match: Match, now: number, standing: readonly string[], wobble: Readonly<Record<string, number>>, wasSlippery: boolean): MatchEvent[] {
	const events: MatchEvent[] = []
	const elapsed = now - match.since
	if (match.phase === "count" && elapsed >= COUNT_SECONDS) {
		match.phase = "fight"
		match.since = now
		events.push({ kind: "fight" })
	} else if (match.phase === "fight") {
		if (!wasSlippery && elapsed >= SLIPPERY_AT) events.push({ kind: "slippery" })
		const alive = standing.filter((id) => match.roster.includes(id))
		const timeUp = elapsed >= FIGHT_MAX
		if (alive.length <= 1 || timeUp) {
			let winner: string | null = alive.length === 1 ? (alive[0] ?? null) : null
			if (!winner && timeUp && alive.length > 1) winner = [...alive].sort((a, b) => (wobble[a] ?? 0) - (wobble[b] ?? 0))[0] ?? null
			if (winner) {
				match.scores[winner] = (match.scores[winner] ?? 0) + WIN_POINTS
				match.wins[winner] = (match.wins[winner] ?? 0) + 1
			}
			match.roundWinner = winner
			match.phase = "end"
			match.since = now
			events.push({ kind: "roundWon", winner })
		}
	} else if (match.phase === "end" && elapsed >= END_HOLD) {
		if (match.round >= ROUNDS) {
			match.phase = "over"
			match.since = now
			events.push({ kind: "over", champions: champions(match) })
		} else {
			match.round += 1
			match.phase = "count"
			match.since = now
			match.roundWinner = null
			events.push({ kind: "round", round: match.round })
		}
	}
	return events
}

/** Most points; a tie shares the title. */
export function champions(match: Match): string[] {
	const best = Math.max(...match.roster.map((id) => match.scores[id] ?? 0))
	return match.roster.filter((id) => (match.scores[id] ?? 0) === best)
}

/** A player left: they stop counting, and the round does not wait for them. */
export function dropFromMatch(match: Match, id: string) {
	match.roster = match.roster.filter((seat) => seat !== id)
}

// ---- bots ----

/** A small seeded generator (mulberry32), so a bot's fight replays the same in a test. */
export function seeded(seed: number): () => number {
	let a = seed >>> 0
	return () => {
		a = (a + 0x6d2b79f5) >>> 0
		let t = a
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

export type Difficulty = "mudah" | "sedang" | "susah"

/** Where each difficulty starts, and how much sharper the bots get every round. */
export const DIFFICULTY: Record<Difficulty, { start: number; perRound: number }> = {
	mudah: { start: 0.05, perRound: 0.1 },
	sedang: { start: 0.35, perRound: 0.12 },
	susah: { start: 0.7, perRound: 0.12 },
}

export const botLevel = (difficulty: Difficulty, round: number) => Math.min(0.95, DIFFICULTY[difficulty].start + DIFFICULTY[difficulty].perRound * (round - 1))

export interface Brain {
	/** Next time the bot looks again: its reaction time. */
	thinkAt: number
	move: -1 | 0 | 1
	block: boolean
	wantSwing: boolean
	/** 0 easy to 1 sharp. */
	level: number
	/** An easy bot would rather pick on another bot than on the player: this is the player. */
	spare: string | null
}

export const brain = (level: number, spare: string | null = null): Brain => ({ thinkAt: 0, move: 0, block: false, wantSwing: false, level, spare })

/**
 * What a bot does now. Bots read the same things a person sees: distance, wobble, a raised pillow.
 * An easy bot is slow to react, swings from too far (and misses), rarely blocks, and goes for the
 * other bots first; a sharp one does none of that.
 */
export function think(bot: Fighter, mind: Brain, others: readonly Fighter[], now: number, rand: () => number): Input & { swing: boolean } {
	const level = mind.level
	if (now >= mind.thinkAt) {
		mind.thinkAt = now + 0.6 - level * 0.42 + rand() * 0.25
		mind.block = false
		mind.wantSwing = false
		mind.move = 0
		// Pick a target: the nearest, but an easy bot counts the player as further away than they are.
		let target: Fighter | null = null
		let best = Number.POSITIVE_INFINITY
		for (const other of others) {
			if (other.id === bot.id || other.fallen) continue
			const score = Math.abs(other.x - bot.x) + (other.id === mind.spare ? (1 - level) * 1.6 : 0)
			if (score < best) {
				best = score
				target = other
			}
		}
		if (target) {
			const dx = target.x - bot.x
			const dist = Math.abs(dx)
			const toward = (Math.sign(dx) || 1) as 1 | -1
			bot.face = toward
			const nearEdge = Math.abs(bot.x) > LOG_HALF - 1.1
			if (target.swinging && dist < REACH + 0.3 && rand() < 0.04 + level * 0.6) mind.block = true
			else if (bot.wobble > 62 && level > 0.3 && !nearEdge && rand() < 0.7) mind.move = (-toward) as -1 | 1
			else if (nearEdge && Math.sign(bot.x) !== toward && rand() < 0.8) mind.move = toward
			else if (dist > REACH * 0.8) {
				// Misjudging the distance: an easy bot swings at the air.
				if (dist < REACH + 1 && rand() < (1 - level) * 0.4) mind.wantSwing = true
				else mind.move = toward
			} else if (rand() < 0.3 + level * 0.4) mind.wantSwing = true
			else if (dist < 0.9) mind.move = (-toward) as -1 | 1
		}
	}
	const go = mind.wantSwing && canSwing(bot, now)
	if (go) mind.wantSwing = false
	return { move: mind.move, block: mind.block, swing: go }
}
