import {
	CircleGeometry,
	Color,
	CylinderGeometry,
	DirectionalLight,
	DoubleSide,
	Fog,
	Group,
	HemisphereLight,
	Mesh,
	MeshBasicMaterial,
	PCFSoftShadowMap,
	PerspectiveCamera,
	PlaneGeometry,
	RingGeometry,
	Scene,
	SphereGeometry,
	SRGBColorSpace,
	Vector3,
	WebGLRenderer,
	BufferGeometry,
	Float32BufferAttribute,
	ConeGeometry,
	type MeshToonMaterial,
} from "three"
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js"
import { createPlup, type PlupHandle } from "@plupin/character/three"
import { Emitter, shakeOffset, tween, ease } from "./fx"
import { LOG_HALF } from "./rules"
import { QUALITY, type Quality } from "./settings"
import { canvasTexture, outlined, toon } from "./toon"

/**
 * The village field on Independence Day: a bamboo log over a mud pond, red-and-white bunting, flags,
 * and the neighbours on the far bank. From the camera: mud, the log across the screen, the crowd.
 * Nothing here knows the rules; the game tells it where to look and what to splash.
 */
export const LOG_Y = 1.3
/** Where a Plup's feet stand on the log. */
export const FEET_Y = LOG_Y + 0.2
export const MUD_Y = 0.02
const LOG_RADIUS = 0.22

const bambooSkin = canvasTexture(
	256,
	64,
	(ctx) => {
		ctx.fillStyle = "#c9b04a"
		ctx.fillRect(0, 0, 256, 64)
		for (let i = 0; i < 64; i += 4) {
			ctx.fillStyle = i % 8 ? "#d6bd57" : "#bba142"
			ctx.fillRect(0, i, 256, 2)
		}
		for (const at of [0, 90, 170]) {
			ctx.fillStyle = "#8f7a2c"
			ctx.fillRect(at, 0, 5, 64)
			ctx.fillStyle = "#e6d27a"
			ctx.fillRect(at + 5, 0, 2, 64)
		}
	},
	{ repeat: [3, 1], pixel: true },
)

function skyTexture() {
	return canvasTexture(1024, 512, (ctx) => {
		const g = ctx.createLinearGradient(0, 0, 0, 512)
		g.addColorStop(0, "#58b4ff")
		g.addColorStop(0.55, "#bfe6ff")
		g.addColorStop(0.8, "#ffe9b8")
		ctx.fillStyle = g
		ctx.fillRect(0, 0, 1024, 512)
		// clouds
		ctx.fillStyle = "rgba(255,255,255,0.92)"
		for (const [x, y, s] of [[160, 90, 1], [520, 60, 1.3], [840, 120, 0.9]] as const) {
			for (const [dx, dy, r] of [[0, 0, 34], [36, -14, 40], [78, 0, 32], [40, 12, 30]] as const) {
				ctx.beginPath()
				ctx.arc(x + dx * s, y + dy * s, r * s, 0, Math.PI * 2)
				ctx.fill()
			}
		}
		// far hills, then palm trees and village roofs
		ctx.fillStyle = "#86c3a0"
		ctx.beginPath()
		ctx.moveTo(0, 380)
		for (let x = 0; x <= 1024; x += 32) ctx.lineTo(x, 350 - Math.sin(x / 140) * 34 - Math.sin(x / 47) * 8)
		ctx.lineTo(1024, 512)
		ctx.lineTo(0, 512)
		ctx.fill()
		ctx.fillStyle = "#5aa56f"
		ctx.beginPath()
		ctx.moveTo(0, 420)
		for (let x = 0; x <= 1024; x += 32) ctx.lineTo(x, 400 - Math.sin(x / 90 + 1) * 20)
		ctx.lineTo(1024, 512)
		ctx.lineTo(0, 512)
		ctx.fill()
		const roofs = [[90, "#c2452f"], [250, "#d9653b"], [700, "#b8432c"], [880, "#d0583a"]] as const
		for (const [x, color] of roofs) {
			ctx.fillStyle = "#f4e3c1"
			ctx.fillRect(x - 40, 380, 80, 50)
			ctx.fillStyle = color
			ctx.beginPath()
			ctx.moveTo(x - 56, 384)
			ctx.lineTo(x, 340)
			ctx.lineTo(x + 56, 384)
			ctx.fill()
			ctx.fillStyle = "#6b4a2b"
			ctx.fillRect(x - 10, 400, 20, 30)
		}
		for (const x of [180, 420, 610, 960]) {
			ctx.strokeStyle = "#7a5a34"
			ctx.lineWidth = 8
			ctx.beginPath()
			ctx.moveTo(x, 440)
			ctx.quadraticCurveTo(x + 10, 360, x + 4, 300)
			ctx.stroke()
			ctx.fillStyle = "#3f9a5a"
			for (let i = 0; i < 6; i += 1) {
				const a = (i / 6) * Math.PI * 2
				ctx.beginPath()
				ctx.ellipse(x + 4 + Math.cos(a) * 26, 300 + Math.sin(a) * 10, 34, 9, a, 0, Math.PI * 2)
				ctx.fill()
			}
		}
	})
}

const banner = () =>
	canvasTexture(1024, 160, (ctx) => {
		ctx.fillStyle = "#fff6e0"
		ctx.fillRect(0, 0, 1024, 160)
		ctx.fillStyle = "#d8262e"
		ctx.fillRect(0, 0, 1024, 26)
		ctx.fillRect(0, 134, 1024, 26)
		ctx.fillStyle = "#d8262e"
		ctx.font = "900 70px system-ui, sans-serif"
		ctx.textAlign = "center"
		ctx.textBaseline = "middle"
		ctx.fillText("LOMBA PERANG BANTAL", 512, 74)
		ctx.font = "800 26px system-ui, sans-serif"
		ctx.fillStyle = "#3a2a1a"
		ctx.fillText("MERIAHKAN HUT RI · WARGA RT 05 DESA PLUPIN", 512, 118)
	})

const CROWD_COLORS = ["#ff8a4c", "#4cc98a", "#c39bff", "#ffd24d", "#ff6f91", "#5ec8e5", "#f2f2f2", "#9b6bff"]

interface Ripple {
	mesh: Mesh
	t: number
}

export class Arena {
	readonly renderer: WebGLRenderer
	readonly scene = new Scene()
	readonly camera = new PerspectiveCamera(38, 1, 0.1, 120)
	private readonly sun: DirectionalLight
	private aspect = 1
	private readonly look = new Vector3(0, LOG_Y + 0.6, 0)
	private readonly wantLook = new Vector3(0, LOG_Y + 0.6, 0)
	private distance = 18
	private wantDistance = 18
	/** A punch-in on a knock-out: shortens the camera distance for a moment. */
	private punch = 0
	private readonly log: Group
	private readonly logMat: MeshToonMaterial
	private readonly crowd: { plup: PlupHandle; base: number; jump: number; phase: number }[] = []
	private readonly flags: Mesh[] = []
	private readonly ripples: Ripple[] = []
	private readonly bunting: Mesh[] = []
	readonly feathers: Emitter
	readonly mud: Emitter
	readonly sparks: Emitter
	readonly confetti: Emitter[]
	private particles = 1
	private slick = 0
	private wiggle = 0

	constructor(canvas: HTMLCanvasElement) {
		this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" })
		this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
		this.renderer.shadowMap.enabled = true
		this.renderer.shadowMap.type = PCFSoftShadowMap
		this.renderer.outputColorSpace = SRGBColorSpace
		this.scene.background = new Color("#9fd6ff")
		this.scene.fog = new Fog("#cfeaff", 30, 70)
		this.sun = this.lights()
		this.ground()
		this.log = new Group()
		this.logMat = toon("#ffffff", { map: bambooSkin })
		this.buildLog()
		this.decorate()
		this.feathers = new Emitter(this.scene, "square", 0xffffff, 0.16, { capacity: 260 })
		this.mud = new Emitter(this.scene, "dot", 0x6e4425, 0.34, { capacity: 260 })
		this.sparks = new Emitter(this.scene, "star", 0xffe066, 0.3, { additive: true, capacity: 120 })
		this.confetti = [0xff3b5c, 0xffd24d, 0x4cc98a, 0x3d7bff, 0xffffff].map((color) => new Emitter(this.scene, "square", color, 0.14, { capacity: 140 }))
	}

	private lights(): DirectionalLight {
		this.scene.add(new HemisphereLight(0xfff4dc, 0x6f8f5a, 1.0))
		const sun = new DirectionalLight(0xfff0cf, 2.3)
		sun.position.set(-6, 14, 9)
		sun.castShadow = true
		sun.shadow.mapSize.set(2048, 2048)
		Object.assign(sun.shadow.camera, { left: -11, right: 11, top: 8, bottom: -6 })
		sun.shadow.bias = -0.0004
		this.scene.add(sun)
		const rim = new DirectionalLight(0xb9d6ff, 0.6)
		rim.position.set(6, 5, -8)
		this.scene.add(rim)
		return sun
	}

	private ground() {
		const sky = new Mesh(new PlaneGeometry(120, 40), new MeshBasicMaterial({ map: skyTexture(), fog: false }))
		sky.position.set(0, 12, -30)
		this.scene.add(sky)
		const grass = new Mesh(new PlaneGeometry(140, 80), toon("#7cc463"))
		grass.rotation.x = -Math.PI / 2
		grass.position.y = -0.02
		grass.receiveShadow = true
		this.scene.add(grass)
		// The pond: a lip of darker earth, then the mud itself, slightly glossy.
		const lip = new Mesh(new CircleGeometry(1, 48), toon("#9a6a3c"))
		lip.rotation.x = -Math.PI / 2
		lip.scale.set(LOG_HALF + 3.6, 4.4, 1)
		lip.position.y = 0
		lip.receiveShadow = true
		const mud = new Mesh(new CircleGeometry(1, 48), toon("#7b4e2a"))
		mud.rotation.x = -Math.PI / 2
		mud.scale.set(LOG_HALF + 3, 3.7, 1)
		mud.position.y = MUD_Y
		mud.receiveShadow = true
		this.scene.add(lip, mud)
		for (let i = 0; i < 14; i += 1) {
			const gloss = new Mesh(new CircleGeometry(1, 14), new MeshBasicMaterial({ color: "#a2724a", transparent: true, opacity: 0.55 }))
			gloss.rotation.x = -Math.PI / 2
			const a = i * 2.39
			gloss.scale.set(0.3 + (i % 4) * 0.15, 0.12 + (i % 3) * 0.05, 1)
			gloss.position.set(Math.cos(a) * (2 + (i % 5)), MUD_Y + 0.01, Math.sin(a) * 2.4)
			this.scene.add(gloss)
		}
		// Reeds and stones around the edge.
		for (let i = 0; i < 26; i += 1) {
			const a = (i / 26) * Math.PI * 2
			const r = 1.02 + (i % 3) * 0.03
			const x = Math.cos(a) * (LOG_HALF + 3.6) * r
			const z = Math.sin(a) * 4.4 * r
			if (z > 3) continue
			if (i % 3 === 0) {
				const stone = outlined(new Mesh(new SphereGeometry(0.28, 8, 6), toon("#b8b0a2")), 0.02)
				stone.scale.set(1.3, 0.6, 1)
				stone.position.set(x, 0.1, z)
				this.scene.add(stone)
			} else {
				const reed = new Mesh(new ConeGeometry(0.08, 1.1 + (i % 4) * 0.2, 5), toon("#4f9a45"))
				reed.position.set(x, 0.5, z)
				reed.rotation.z = (i % 2 ? 1 : -1) * 0.15
				this.scene.add(reed)
			}
		}
	}

	private buildLog() {
		const length = LOG_HALF * 2 + 0.9
		const body = outlined(new Mesh(new CylinderGeometry(LOG_RADIUS, LOG_RADIUS, length, 18), this.logMat), 0.025)
		body.rotation.z = Math.PI / 2
		body.castShadow = true
		body.receiveShadow = true
		this.log.add(body)
		// Rings of twine where the log is lashed, and a small red-white sash at the middle.
		for (const x of [-LOG_HALF - 0.2, LOG_HALF + 0.2]) {
			const tie = new Mesh(new CylinderGeometry(LOG_RADIUS + 0.03, LOG_RADIUS + 0.03, 0.16, 16), toon("#8a5a2b"))
			tie.rotation.z = Math.PI / 2
			tie.position.x = x
			this.log.add(tie)
		}
		for (const [x, color] of [[-0.07, "#d8262e"], [0.07, "#ffffff"]] as const) {
			const sash = new Mesh(new CylinderGeometry(LOG_RADIUS + 0.02, LOG_RADIUS + 0.02, 0.14, 16), toon(color))
			sash.rotation.z = Math.PI / 2
			sash.position.x = x
			this.log.add(sash)
		}
		this.log.position.y = LOG_Y
		this.scene.add(this.log)
		// A-frame trestles at both ends, standing in the mud.
		for (const side of [-1, 1]) {
			for (const lean of [-1, 1]) {
				const leg = outlined(new Mesh(new CylinderGeometry(0.09, 0.11, LOG_Y + 0.6, 10), toon("#a88c3a", { map: bambooSkin })), 0.02)
				leg.position.set(side * (LOG_HALF + 0.35), (LOG_Y + 0.2) / 2, lean * 0.35)
				leg.rotation.x = lean * 0.32
				leg.castShadow = true
				this.scene.add(leg)
			}
		}
	}

	private decorate() {
		const sign = new Mesh(new PlaneGeometry(9, 1.4), toon("#ffffff", { map: banner() }))
		sign.position.set(0, 4.35, -7.2)
		this.scene.add(sign)
		for (const x of [-4.6, 4.6]) {
			const post = outlined(new Mesh(new CylinderGeometry(0.08, 0.1, 5.1, 8), toon("#8a5a2b")), 0.02)
			post.position.set(x, 2.55, -7.25)
			this.scene.add(post)
		}
		// Flag poles with the red-and-white, waving.
		for (const x of [-9, 9]) {
			const pole = outlined(new Mesh(new CylinderGeometry(0.06, 0.08, 7, 8), toon("#f2f2f2")), 0.02)
			pole.position.set(x, 3.5, -5)
			const knob = new Mesh(new SphereGeometry(0.14, 10, 8), toon("#e0b43a"))
			knob.position.set(x, 7.05, -5)
			const flag = new Mesh(new PlaneGeometry(1.8, 1.2, 12, 2), toon("#ffffff", {
				side: DoubleSide,
				map: canvasTexture(64, 64, (ctx) => {
					ctx.fillStyle = "#d8262e"
					ctx.fillRect(0, 0, 64, 32)
					ctx.fillStyle = "#ffffff"
					ctx.fillRect(0, 32, 64, 32)
				}),
			}))
			flag.position.set(x + 0.95, 6.3, -5)
			this.flags.push(flag)
			this.scene.add(pole, knob, flag)
		}
		// Bunting: two sagging strings of little triangle flags.
		for (const [y, z] of [[6.7, -3.6], [7.0, -5.6]] as const) {
			const count = 26
			for (let i = 0; i < count; i += 1) {
				const t = i / (count - 1)
				const x = -10 + t * 20
				const sag = Math.sin(t * Math.PI) * 0.9
				const geometry = new BufferGeometry()
				geometry.setAttribute("position", new Float32BufferAttribute([-0.28, 0, 0, 0.28, 0, 0, 0, -0.5, 0], 3))
				geometry.computeVertexNormals()
				const tri = new Mesh(geometry, new MeshBasicMaterial({ color: i % 2 ? "#ffffff" : "#e3262f", side: DoubleSide }))
				tri.position.set(x, y - sag, z)
				this.bunting.push(tri)
				this.scene.add(tri)
			}
		}
		// The neighbours on the far bank.
		const hats = ["peci", null, "caping", null, "peci", null, null, "caping"]
		for (let i = 0; i < 8; i += 1) {
			const plup = createPlup({ color: CROWD_COLORS[i] ?? "#ff8a4c", face: i % 3 === 0 ? "stars" : i % 3 === 1 ? "teriak" : "sparkle" })
			const s = 0.78 + (i % 3) * 0.1
			plup.object.scale.setScalar(s)
			const x = -7.4 + i * 2.1 + (i % 2) * 0.3
			const z = -4.7 - (i % 2) * 0.9
			plup.object.position.set(x, 0, z)
			plup.object.rotation.y = -x * 0.04
			const hat = hats[i]
			if (hat === "peci") {
				const cap = outlined(new Mesh(new CylinderGeometry(0.27, 0.3, 0.26, 14), toon("#1c1b24")), 0.015)
				cap.position.y = 1.2
				plup.bone("body")?.add(cap)
			} else if (hat === "caping") {
				const brim = outlined(new Mesh(new ConeGeometry(0.72, 0.26, 16), toon("#e6c470")), 0.015)
				brim.position.y = 1.13
				plup.bone("body")?.add(brim)
			}
			// Some hold a little flag.
			if (i % 2 === 0) {
				const stick = new Mesh(new CylinderGeometry(0.015, 0.015, 0.7, 5), toon("#8a5a2b"))
				stick.position.set(0, -0.3, 0.1)
				const tiny = new Mesh(new PlaneGeometry(0.34, 0.22), new MeshBasicMaterial({ side: DoubleSide, map: canvasTexture(8, 8, (ctx) => {
					ctx.fillStyle = "#d8262e"
					ctx.fillRect(0, 0, 8, 4)
					ctx.fillStyle = "#fff"
					ctx.fillRect(0, 4, 8, 4)
				}) }))
				tiny.position.set(0.17, 0.0, 0.1)
				stick.add(tiny)
				plup.bone("armR")?.add(stick)
			}
			plup.play("idle")
			this.scene.add(plup.object)
			this.crowd.push({ plup, base: z, jump: 0, phase: i * 0.7 })
		}
	}

	/** The neighbours jump and wave: 0.3 for a hit, 1 for a splash. */
	cheer(amount: number) {
		for (const member of this.crowd) if (Math.random() < 0.35 + amount * 0.6) member.jump = Math.max(member.jump, amount * (0.6 + Math.random() * 0.5))
	}

	/** A body landing in the mud: brown spray, rings on the surface, and the crowd goes up. */
	splash(x: number, z = 0.6) {
		const at = new Vector3(x, MUD_Y + 0.1, z)
		this.mud.emit(at, Math.round(70 * this.particles), { speed: 3.2, up: 1.8, spread: 1, life: 1.1, gravity: 9 })
		for (let i = 0; i < 3; i += 1) {
			const ring = new Mesh(new RingGeometry(0.7, 0.86, 32), new MeshBasicMaterial({ color: "#c79a6a", transparent: true, opacity: 0.8 }))
			ring.rotation.x = -Math.PI / 2
			ring.position.set(x, MUD_Y + 0.02, z)
			this.scene.add(ring)
			this.ripples.push({ mesh: ring, t: -i * 0.18 })
		}
		this.cheer(1)
	}

	/** A pillow landing: feathers (or confetti) burst from the point of impact. */
	burst(at: Vector3, power: number, confetti: boolean) {
		const count = Math.round((confetti ? 14 : 26) * power * this.particles)
		if (confetti) for (const emitter of this.confetti) emitter.emit(at, count, { speed: 2.6, up: 1.3, spread: 1, life: 1.3, gravity: 3, drag: 1.4 })
		else this.feathers.emit(at, count, { speed: 2.2, up: 0.9, spread: 1, life: 1.2, gravity: 1.6, drag: 2.2 })
		this.sparks.emit(at, Math.round(6 * power), { speed: 3, up: 0.6, life: 0.3, gravity: 0 })
	}

	/** Confetti rain over the whole log, for a round won. */
	party(x: number) {
		for (const emitter of this.confetti) emitter.emit(new Vector3(x, FEET_Y + 3.2, 0.3), Math.round(26 * this.particles), { speed: 2.4, up: 1.6, spread: 1.4, life: 2.2, gravity: 2.4, drag: 1.2 })
		this.cheer(0.9)
	}

	/** The log after the oiling: a glossy darker sheen and a slow shiver. */
	setSlick(on: boolean) {
		this.slick = on ? 1 : 0
		this.logMat.color.set(on ? "#ffd59a" : "#ffffff")
	}

	/** A jolt of the log, when someone is knocked hard. */
	jolt(amount: number) {
		this.wiggle = Math.min(1, this.wiggle + amount)
	}

	/** Frame the fighters still standing: wide when they are apart, closer when they meet. */
	frame(minX: number, maxX: number) {
		const portraitish = this.aspect < 0.8
		// Never wider than the fighters plus a body's width of padding on each side.
		const span = Math.max(portraitish ? 3.2 : 5.6, maxX - minX + (portraitish ? 1.5 : 3.4))
		const tan = Math.tan((this.camera.fov * Math.PI) / 360)
		const byWidth = span / (2 * tan * this.aspect)
		const byHeight = 5.4 / (2 * tan)
		this.wantDistance = Math.min(34, Math.max(byWidth, byHeight, 9))
		const portrait = this.aspect < 0.8
		this.wantLook.set((minX + maxX) / 2 * (portrait ? 0.7 : 0.45), LOG_Y + (portrait ? 0.9 : 0.55), 0)
	}

	/** A short punch-in, for a knock-out. */
	punchIn(amount = 0.18) {
		this.punch = Math.max(this.punch, amount)
	}

	resize() {
		const canvas = this.renderer.domElement
		const width = canvas.clientWidth || window.innerWidth
		const height = canvas.clientHeight || window.innerHeight
		this.renderer.setSize(width, height, false)
		this.aspect = width / Math.max(1, height)
		this.camera.aspect = this.aspect
		this.camera.updateProjectionMatrix()
	}

	setQuality(quality: Quality) {
		const level = QUALITY[quality]
		this.renderer.setPixelRatio(Math.min(level.pixelRatio, window.devicePixelRatio || 1))
		this.renderer.shadowMap.enabled = level.shadows
		this.sun.castShadow = level.shadows
		this.particles = level.particles
		this.resize()
	}

	/** A world point as a pixel position inside the canvas. */
	project(point: Vector3): { x: number; y: number } {
		const v = point.clone().project(this.camera)
		const canvas = this.renderer.domElement
		return { x: ((v.x + 1) / 2) * canvas.clientWidth, y: ((1 - v.y) / 2) * canvas.clientHeight }
	}

	render(dt: number, t: number) {
		this.feathers.update(dt)
		this.mud.update(dt)
		this.sparks.update(dt)
		for (const emitter of this.confetti) emitter.update(dt)
		for (let i = this.ripples.length - 1; i >= 0; i -= 1) {
			const ripple = this.ripples[i]
			if (!ripple) continue
			ripple.t += dt
			if (ripple.t < 0) continue
			const p = ripple.t / 1.1
			ripple.mesh.scale.setScalar(0.4 + p * 2.4)
			;(ripple.mesh.material as MeshBasicMaterial).opacity = Math.max(0, 0.8 * (1 - p))
			if (p >= 1) {
				this.scene.remove(ripple.mesh)
				ripple.mesh.geometry.dispose()
				this.ripples.splice(i, 1)
			}
		}
		for (const member of this.crowd) {
			member.jump = Math.max(0, member.jump - dt * 0.9)
			const hop = Math.abs(Math.sin(t * (member.jump > 0.05 ? 11 : 2.2) + member.phase)) * (member.jump > 0.05 ? 0.55 * member.jump + 0.1 : 0.05)
			member.plup.object.position.y = hop
			member.plup.pose(member.jump > 0.05 ? { armR: { x: -2.6 + Math.sin(t * 14 + member.phase) * 0.4 }, armL: { x: -2.4 } } : {})
			member.plup.update(dt)
		}
		for (const [i, flag] of this.flags.entries()) {
			const position = flag.geometry.attributes.position
			if (!position) continue
			for (let v = 0; v < position.count; v += 1) {
				const x = position.getX(v)
				position.setZ(v, Math.sin(x * 3 + t * 5 + i) * 0.12 * (x + 0.9))
			}
			position.needsUpdate = true
		}
		for (const [i, tri] of this.bunting.entries()) tri.rotation.x = Math.sin(t * 2.4 + i * 0.6) * 0.25
		this.wiggle = Math.max(0, this.wiggle - dt * 2.5)
		this.log.position.y = LOG_Y + Math.sin(t * 38) * this.wiggle * 0.05 + Math.sin(t * 7) * this.slick * 0.012
		this.log.rotation.x = Math.sin(t * 31) * this.wiggle * 0.08
		this.punch = Math.max(0, this.punch - dt * 0.5)
		const k = 1 - Math.exp(-dt * 3.2)
		this.distance += (this.wantDistance * (1 - this.punch) - this.distance) * k
		this.look.lerp(this.wantLook, k)
		const shakeBy = shakeOffset(dt, t)
		this.camera.position.set(this.look.x + shakeBy.x, this.look.y + this.distance * 0.2 + shakeBy.y, this.distance)
		this.camera.lookAt(this.look)
		this.renderer.render(this.scene, this.camera)
	}
}

export const pillowMesh = (color: string, konfeti: boolean) => {
	const map = konfeti
		? canvasTexture(64, 64, (ctx) => {
				const colors = ["#ff3b5c", "#ffd24d", "#4cc98a", "#3d7bff", "#c39bff"]
				for (let i = 0; i < 5; i += 1) {
					ctx.fillStyle = colors[i] ?? "#fff"
					ctx.fillRect(0, i * 13, 64, 13)
				}
				ctx.fillStyle = "#ffffff"
				for (let i = 0; i < 18; i += 1) ctx.fillRect((i * 23) % 60, (i * 37) % 60, 4, 4)
			})
		: color === "batik"
			? canvasTexture(64, 64, (ctx) => {
					ctx.fillStyle = "#6b3b1f"
					ctx.fillRect(0, 0, 64, 64)
					ctx.strokeStyle = "#e8c07a"
					ctx.lineWidth = 3
					for (let y = 0; y < 64; y += 16)
						for (let x = 0; x < 64; x += 16) {
							ctx.beginPath()
							ctx.arc(x + 8, y + 8, 5, 0, Math.PI * 2)
							ctx.stroke()
						}
				})
			: color === "kotak"
				? canvasTexture(64, 64, (ctx) => {
						for (let y = 0; y < 4; y += 1)
							for (let x = 0; x < 4; x += 1) {
								ctx.fillStyle = (x + y) % 2 ? "#3d7bff" : "#ffffff"
								ctx.fillRect(x * 16, y * 16, 16, 16)
							}
					})
				: null
	const tint = color === "merah" ? "#ff5a6a" : "#ffffff"
	const pillow = outlined(new Mesh(new RoundedBoxGeometry(0.62, 0.36, 0.2, 3, 0.1), toon(tint, map ? { map } : {})), 0.02)
	pillow.castShadow = true
	return pillow
}

export { ease, tween }
