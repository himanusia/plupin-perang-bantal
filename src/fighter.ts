import { createPlup, type PlupFace, type PlupHandle, type PlupSkin } from "@plupin/character/three"
import { Group, Mesh, type Object3D, Vector3 } from "three"
import { FEET_Y, MUD_Y, pillowMesh } from "./arena"
import { WINDUP } from "./rules"

/**
 * One fighter as drawn: Plup from @plupin/character holding a pillow on the right arm. It is told
 * where to stand and how hard it wobbles (by the rules for my own and the bots, by the room's poses
 * for everyone else) and makes that readable: lean, flail, squash on a hit, a flying fall into the mud.
 */
/** Drawn size. A phone held upright shows a narrow slice of the log, so the bodies are drawn bigger there. */
let SCALE = 0.9
export function setFighterScale(portrait: boolean) {
	SCALE = portrait ? 1.15 : 0.9
}
const SMASH = 0.12

export interface FighterLook {
	color: string
	shape: string
	skin: PlupSkin | undefined
	pillow: string
}

export interface ViewState {
	x: number
	wobble: number
	block: boolean
	fallen: boolean
	face: 1 | -1
	moving: boolean
}

export class FighterView {
	readonly group = new Group()
	private plup: PlupHandle
	private pillow: Mesh
	private key = ""
	private konfeti = false
	/** Seconds since the swing started, or -1. */
	private swingT = -1
	/** Seconds since the fall started, or -1. */
	private fallT = -1
	private fallFrom = 0
	private fallDir = 1
	private squash = 0
	private squashV = 0
	private flash = 0
	private yaw = 0
	private hop = 0
	private walk = 0
	private win = 0
	private face: PlupFace = "smug"
	/** Called once when a falling fighter hits the mud. */
	onSplash: (x: number) => void = () => {}

	constructor(
		readonly id: string,
		public name: string,
		look: FighterLook,
		readonly mine: boolean,
	) {
		this.plup = this.build(look)
		this.pillow = this.makePillow(look.pillow)
		this.group.add(this.plup.object)
	}

	private build(look: FighterLook): PlupHandle {
		this.key = JSON.stringify(look)
		const plup = createPlup({ color: look.color, face: "smug", shape: look.shape as never, ...(look.skin ? { skin: look.skin } : {}) })
		plup.object.scale.setScalar(SCALE)
		plup.play("idle")
		return plup
	}

	private makePillow(kind: string): Mesh {
		const pillow = pillowMesh(kind, this.konfeti)
		pillow.position.set(0, -0.42, 0.18)
		pillow.rotation.set(0.2, 0, 0.1)
		this.plup.bone("armR")?.add(pillow)
		return pillow
	}

	setLook(look: FighterLook) {
		if (JSON.stringify(look) === this.key) return
		this.group.remove(this.plup.object)
		this.plup.dispose()
		this.plup = this.build(look)
		this.group.add(this.plup.object)
		this.pillow = this.makePillow(look.pillow)
		this.face = "smug"
	}

	setKonfeti(on: boolean) {
		if (on === this.konfeti) return
		this.konfeti = on
		this.pillow.parent?.remove(this.pillow)
		this.pillow = this.makePillow(JSON.parse(this.key).pillow ?? "putih")
	}

	get usesKonfeti(): boolean {
		return this.konfeti
	}

	/** Back to standing at the start of a round. */
	reset() {
		this.fallT = -1
		this.swingT = -1
		this.win = 0
		this.squash = 0
		this.squashV = 0
		this.group.rotation.set(0, 0, 0)
	}

	swing() {
		this.swingT = 0
	}

	/** A pillow landed on me: squash, a flash of pain. */
	hit(power: number) {
		this.squashV -= 5 * power
		this.flash = 0.35
	}

	celebrate() {
		this.win = 2.6
	}

	/** Where the pillow is, in the world: feathers burst from here. */
	get pillowAt(): Vector3 {
		return new Vector3().setFromMatrixPosition(this.pillow.matrixWorld)
	}

	get head(): Vector3 {
		return new Vector3().setFromMatrixPosition(this.group.matrixWorld).add(new Vector3(0, 1.35, 0))
	}

	get body(): Object3D {
		return this.plup.object
	}

	private setFace(face: PlupFace) {
		if (face === this.face) return
		this.face = face
		this.plup.setFace(face)
	}

	update(dt: number, t: number, s: ViewState) {
		// Squash-and-stretch: a damped spring, kicked by hits and swings.
		this.squashV += (-140 * this.squash - 11 * this.squashV) * dt
		this.squash += this.squashV * dt
		this.flash = Math.max(0, this.flash - dt)
		this.win = Math.max(0, this.win - dt)
		const body = this.plup.object
		const k = Math.max(-0.35, Math.min(0.35, this.squash))
		body.scale.set(SCALE * (1 - k * 0.55), SCALE * (1 + k), SCALE * (1 - k * 0.55))

		if (s.fallen) {
			this.updateFall(dt, t, s)
			this.plup.update(dt)
			return
		}
		this.fallT = -1
		this.fallFrom = s.x
		const w = s.wobble / 100
		// Turn three quarters towards the opponent, so the face stays readable from the camera.
		const want = s.face * 0.95
		this.yaw += (want - this.yaw) * Math.min(1, dt * 12)
		this.walk += s.moving ? dt * 14 : 0
		this.hop = s.moving ? Math.abs(Math.sin(this.walk)) * 0.14 : this.hop * Math.max(0, 1 - dt * 14)
		const sway = Math.sin(t * (5 + w * 9)) * w * 0.5 + Math.sin(t * 13.7) * Math.max(0, w - 0.6) * 0.25
		this.group.position.set(s.x, FEET_Y + this.hop + (this.win > 0 ? Math.abs(Math.sin(this.win * 9)) * 0.5 : 0), 0)
		this.group.rotation.set(0, this.yaw, sway)

		// Arms: the swing wins, then the block, then the wobble flail, then holding the pillow ready.
		let armR = { x: -0.7, y: 0, z: -0.15 }
		let armL = { x: -0.3, y: 0, z: 0.2 }
		let lean = 0
		if (this.swingT >= 0) {
			this.swingT += dt
			const a = this.swingT
			if (a < WINDUP) {
				const p = a / WINDUP
				armR = { x: -0.7 - 2.5 * p, y: 0, z: -0.3 * p }
				lean = -0.25 * p
			} else if (a < WINDUP + SMASH) {
				const p = (a - WINDUP) / SMASH
				armR = { x: -3.2 + 3.0 * p, y: 0, z: -0.3 + 0.2 * p }
				lean = -0.25 + 0.6 * p
				if (p < 0.2 && this.squashV <= 0.5) this.squashV += 2.4
			} else if (a < 0.48) {
				const p = (a - WINDUP - SMASH) / (0.48 - WINDUP - SMASH)
				armR = { x: -0.2 - 0.5 * p, y: 0, z: -0.1 }
				lean = 0.35 * (1 - p)
			} else this.swingT = -1
			armL = { x: 0.3, y: 0, z: 0.5 }
		} else if (s.block) {
			armR = { x: -1.55, y: 0.5, z: 0.35 }
			armL = { x: -1.45, y: -0.4, z: -0.3 }
			lean = -0.12
		} else if (w > 0.55) {
			const f = (w - 0.55) / 0.45
			armR = { x: -1.2 + Math.sin(t * 19) * 1.3 * f, y: 0, z: -0.6 - f }
			armL = { x: -1.2 + Math.cos(t * 17) * 1.3 * f, y: 0, z: 0.6 + f }
		} else if (this.win > 0) {
			armR = { x: -2.9, y: 0, z: -0.2 }
			armL = { x: -2.9, y: 0, z: 0.2 }
		}
		this.plup.pose({ armR, armL, torso: { x: lean } })
		this.plup.play(s.moving ? "walk" : "idle")

		this.setFace(this.flash > 0 ? "pain" : this.win > 0 ? "stars" : w > 0.6 ? "shock" : this.swingT >= 0 ? "teriak" : s.block ? "serious" : w > 0.3 ? "ngomel" : "smug")
		this.plup.update(dt)
	}

	private updateFall(dt: number, t: number, s: ViewState) {
		if (this.fallT < 0) {
			this.fallT = 0
			this.fallFrom = this.group.position.x
			this.fallDir = Math.abs(s.x) > 3.9 ? Math.sign(s.x) || 1 : Math.sign(s.x - this.fallFrom) || (Math.random() < 0.5 ? -1 : 1)
			this.flash = 0
			this.plup.setFace("shock")
			this.face = "shock"
		}
		const before = this.fallT
		this.fallT += dt
		const T = 0.62
		const p = Math.min(1, this.fallT / T)
		const x = this.fallFrom + this.fallDir * 1.5 * p
		const sunk = MUD_Y - 0.55
		const y = FEET_Y + (sunk - FEET_Y) * p + Math.sin(p * Math.PI) * 1.1
		this.group.position.set(x, y + (p >= 1 ? Math.sin(t * 2.4) * 0.04 : 0), 0.7 * p)
		this.group.rotation.set(0, this.yaw * (1 - p), this.fallDir * -Math.sin(p * Math.PI) * 2.2)
		if (before < T && this.fallT >= T) {
			this.squashV -= 6
			this.setFace("cry")
			this.onSplash(x)
		}
		if (p >= 1) {
			this.plup.pose({ armR: { x: -2.8 + Math.sin(t * 9) * 0.3, z: -0.4 }, armL: { x: -2.8 + Math.cos(t * 9) * 0.3, z: 0.4 } })
			this.plup.play("idle")
		} else this.plup.pose({ armR: { x: -2.6, z: -1.2 }, armL: { x: -2.6, z: 1.2 } })
	}

	dispose() {
		this.plup.dispose()
	}
}
