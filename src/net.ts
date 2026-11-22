import { Peers, Room } from "@plupin/game-sdk"
import type { PlupSkin } from "@plupin/character/three"
import type { Match } from "./rules"

/**
 * Everything that touches the room. Authority is "host" for the world (the elected seat runs the
 * match clock and the score) and **the room itself referees every hit**: this is the file to read for
 * `room.claim`.
 *
 * A page never says "I hit you". It publishes its own pose (where its Plup stands) and, when its pillow
 * lands, it *claims* the hit: `room.claim({ kind: "reach", target, weapon: "bantal" })`. The room checks
 * the claim against both seats' last two seconds of poses, the range and the cooldown declared in
 * plupin.json's `referee` block, and answers everyone with a `damage` event, or the attacker alone with
 * an `error` code (`out_of_range`, `cooldown`, `rate_limited`...). Only a `damage` event moves a fighter:
 * a modified page can swing as often as it likes and still only land what the room accepts.
 *
 * Frames on the wire, all small:
 *   look   every seat, on joining and every 4 s  { name, username, color, shape, skin }
 *   pose   every seat, 15 Hz   { p: [x, 0, 0], ry, v, w, b, f, s, k }   the referee reads p; the rest is for drawing
 *   ko     the seat that fell  { by }                                 who knocked me off, for the score
 *   match  the host, on change and every second { match, age }       the whole match, with its phase age
 *   claim  (to the room, never relayed) { kind: "reach", target, weapon: "bantal" }
 */

export const POSE_HZ = 15

export interface Pose {
	/** Feet position. The referee measures reach between two of these. */
	p: [number, number, number]
	ry: number
	v: number
	/** Wobble 0-100. */
	w: number
	/** Blocking, 0 or 1. */
	b: number
	/** Fell into the mud, 0 or 1. */
	f: number
	/** Bumps on every swing, so the others play it. */
	s: number
	/** Konfeti pillow this match, 0 or 1. */
	k: number
}

export interface Look {
	name: string
	username: string | null
	color: string
	shape: string
	skin: PlupSkin | undefined
	pillow: string
}

export interface Remote {
	seat: string
	name: string
	username: string | null
	color: string
	shape: string
	skin: PlupSkin | undefined
	pillow: string
	looks: number
	pose: Pose
}

export interface Hit {
	target: string
	by: string
	hp: number
}

const EMPTY: Pose = { p: [0, 0, 0], ry: 0, v: 0, w: 0, b: 0, f: 0, s: 0, k: 0 }

export class Net {
	readonly room: Room
	readonly remotes = new Map<string, Remote>()
	private readonly peers: Peers<Pose>
	private leader: string | null = null
	onHit: (hit: Hit) => void = () => {}
	onRefused: (code: string) => void = () => {}
	onKo: (seat: string, by: string | null) => void = () => {}
	onMatch: (match: Match, age: number) => void = () => {}
	onHost: (host: boolean) => void = () => {}
	onJoin: (seat: string) => void = () => {}
	onLeave: (seat: string) => void = () => {}
	onLook: (seat: string) => void = () => {}

	constructor(gameId: string, name: string, party?: string) {
		this.room = new Room({ gameId, name, authority: "host", ...(party ? { party } : {}) })
		this.peers = new Peers<Pose>({
			// Position blends; flags and counters take the newest frame.
			blend: (a, b, t) => ({ ...b, p: [a.p[0] + (b.p[0] - a.p[0]) * t, 0, 0], w: a.w + (b.w - a.w) * t }),
			create: (seat) => {
				this.remotes.set(seat, { seat, name: seat.slice(-4), username: null, color: "#3d7bff", shape: "plup", skin: undefined, pillow: "putih", looks: 0, pose: { ...EMPTY } })
				this.onJoin(seat)
			},
			update: (seat, pose) => {
				const remote = this.remotes.get(seat)
				if (remote) remote.pose = pose
			},
			remove: (seat) => {
				this.remotes.delete(seat)
				this.onLeave(seat)
			},
			delayMs: 90,
		})
		this.room.on("relay", ({ frame }) => {
			if (frame.from === this.room.seatId) return
			const data = frame.data as Record<string, unknown>
			if (frame.kind === "pose") this.peers.push(frame.from, performance.now(), data as unknown as Pose)
			else if (frame.kind === "look") this.takeLook(frame.from, data as unknown as Look)
			else if (frame.kind === "ko") this.onKo(frame.from, typeof data.by === "string" ? data.by : null)
			else if (frame.kind === "match" && frame.from === this.leader) this.onMatch(data.match as Match, Number(data.age) || 0)
		})
		// The referee's answer, sent to every seat: the only thing that moves a fighter.
		this.room.on("damage", ({ target, by, hp }) => this.onHit({ target, by, hp }))
		this.room.on("error", ({ code }) => this.onRefused(code))
		this.room.on("host", ({ seat }) => {
			this.leader = seat
			this.onHost(this.isHost)
		})
	}

	private takeLook(seat: string, look: Look) {
		const remote = this.remotes.get(seat)
		if (!remote) return
		const before = JSON.stringify([remote.color, remote.shape, remote.skin, remote.pillow])
		remote.name = String(look.name).slice(0, 24)
		remote.username = typeof look.username === "string" ? look.username.slice(0, 32) : null
		remote.color = /^#[0-9a-f]{6}$/i.test(look.color) ? look.color : "#3d7bff"
		remote.shape = String(look.shape)
		remote.skin = look.skin
		remote.pillow = String(look.pillow ?? "putih").slice(0, 16)
		if (JSON.stringify([remote.color, remote.shape, remote.skin, remote.pillow]) !== before) remote.looks += 1
		this.onLook(seat)
	}

	/** Never throws: a page with no room (a static server) plays solo. */
	async connect(): Promise<boolean> {
		try {
			await this.room.connect()
			return true
		} catch (error) {
			console.warn("perang-bantal: no room, playing solo", error)
			return false
		}
	}

	get joined(): boolean {
		return this.room.state === "joined"
	}
	get seat(): string {
		return this.room.seatId ?? "you"
	}
	get isHost(): boolean {
		return this.leader !== null && this.leader === this.room.seatId
	}
	get hostSeat(): string | null {
		return this.leader
	}
	get players(): number {
		return 1 + this.remotes.size
	}

	sample(now: number) {
		this.peers.sample(now)
	}
	sendLook(look: Look) {
		if (this.joined) this.room.broadcast("look", look)
	}
	sendPose(pose: Pose) {
		if (this.joined) this.room.broadcast("pose", pose)
	}
	sendKo(by: string | null) {
		if (this.joined) this.room.broadcast("ko", { by })
	}
	publishMatch(match: Match, age: number) {
		if (this.joined) this.room.broadcast("match", { match, age })
	}
	/** My pillow landed on `target`: ask the room. The answer comes back as `onHit` or `onRefused`. */
	claimHit(target: string) {
		if (this.joined) this.room.claim({ kind: "reach", target, weapon: "bantal" })
	}
	close() {
		this.room.close()
	}
}
