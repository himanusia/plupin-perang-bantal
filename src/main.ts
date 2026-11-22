import "./style.css"
import { Vector3 } from "three"
import { type Account, guest, loadAccount, type Me, platformOrigin, signIn } from "./account"
import { Arena } from "./arena"
import { sound } from "./audio"
import { FighterView, type FighterLook, setFighterScale } from "./fighter"
import { consumeFreeze, hitStop, shake, tween, updateTweens, ease } from "./fx"
import { Net, POSE_HZ, type Pose } from "./net"
import {
	advance,
	brain,
	type Brain,
	champions,
	dropFromMatch,
	faceNearest,
	type Fighter,
	fighter,
	type Input,
	koCredit,
	type Match,
	newMatch,
	phaseLeft,
	recordKo,
	ROUNDS,
	seeded,
	slipperyAt,
	spawnX,
	step,
	swing,
	swingTarget,
	takeHit,
	WINDUP,
	canSwing,
	think,
	botLevel,
	type Difficulty,
} from "./rules"
import { onSettings, settings, update as updateSettings } from "./settings"
import { buyKonfeti, KONFETI_PRICE, konfetiStock, useKonfeti } from "./shop"

/**
 * The glue: screens, input, the loop. Solo, this page is the whole match (you and three bocil bots).
 * In a party the elected host runs the match clock and the score, every page runs its own fighter,
 * and every hit between people goes through the room's referee (net.ts).
 */
const GAME_ID = "perang-bantal"
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const field = $("field")
const params = new URLSearchParams(location.search)
const party = params.get("p") ?? undefined

const arena = new Arena($<HTMLCanvasElement>("game"))
const clock = () => performance.now() / 1000

// ---- who is playing ----
let account: Account = { status: "guest", me: guest("tamu") }
let me: Me = guest(`tamu-${Math.floor(Math.random() * 900 + 100)}`)
const PILLOWS = [["putih", "#f4f1ea"], ["merah", "#ff5a6a"], ["kotak", "#3d7bff"], ["batik", "#6b3b1f"]] as const
let pillow = (() => {
	try {
		return localStorage.getItem("perang-bantal:pillow") ?? "putih"
	} catch {
		return "putih"
	}
})()
let konfetiCount = 0
let konfetiOn = false
/** The Konfeti pillow is in use for the match being played. */
let konfetiLive = false
let difficulty: Difficulty = (() => {
	try {
		const saved = localStorage.getItem("perang-bantal:difficulty")
		return saved === "sedang" || saved === "susah" ? saved : "mudah"
	} catch {
		return "mudah"
	}
})()
const myLook = (): FighterLook => ({ color: me.color, shape: me.shape, skin: me.skin, pillow })

// ---- the fight ----
type Slot = { id: string; name: string; color: string; view: FighterView; sim: Fighter; mind?: Brain; remote: boolean; tag: HTMLElement; seenSwing: number }
const slots = new Map<string, Slot>()
let mode: "menu" | "solo" | "party" = "menu"
let match: Match | null = null
let myId = "you"
let net: Net | null = null
let wasSlippery = false
let swings = 0
let lastPose = 0
let lastPublish = 0
let timeScale = 1
let slowUntil = 0
const rand = seeded(Date.now() & 0xffff)
const stats = { claims: 0, accepted: 0, refused: 0, hits: 0 }

const BOTS = [["Ucup", "#ff8a4c"], ["Siti", "#ff6f91"], ["Bambang", "#4cc98a"], ["Neng", "#c39bff"], ["Asep", "#ffd24d"], ["Dewi", "#5ec8e5"]] as const

function addSlot(id: string, name: string, look: FighterLook, opts: { mine?: boolean; remote?: boolean; mind?: Brain }): Slot {
	const view = new FighterView(id, name, look, !!opts.mine)
	view.onSplash = (x) => splashed(id, x)
	arena.scene.add(view.group)
	const tag = document.createElement("div")
	tag.className = `pb-tag${opts.mine ? " me" : ""}`
	tag.innerHTML = '<span class="nm"></span><span class="wob"><i></i></span>'
	;(tag.querySelector(".nm") as HTMLElement).textContent = opts.mine ? `${name} (kamu)` : name
	$("tags").append(tag)
	const slot: Slot = { id, name, color: look.color, view, sim: fighter(id, 0), remote: !!opts.remote, tag, seenSwing: 0, ...(opts.mind ? { mind: opts.mind } : {}) }
	slots.set(id, slot)
	return slot
}

function clearSlots() {
	for (const slot of slots.values()) {
		arena.scene.remove(slot.view.group)
		slot.view.dispose()
		slot.tag.remove()
	}
	slots.clear()
}

const sims = () => [...slots.values()].filter((s) => match?.roster.includes(s.id)).map((s) => s.sim)
const mine = () => slots.get(myId)

/** Put everyone in the roster at their spot for a new round. */
function placeForRound() {
	if (!match) return
	const n = match.roster.length
	match.roster.forEach((id, index) => {
		const slot = slots.get(id)
		if (!slot) return
		const keepSwing = slot.sim.swingAt
		slot.sim = fighter(id, spawnX(index, n))
		slot.sim.swingAt = Math.min(keepSwing, clock() - 1)
		slot.view.reset()
		if (slot.mind) slot.mind.level = botLevel(difficulty, match!.round)
	})
	wasSlippery = false
	arena.setSlick(false)
}

// ---- input ----
const keys = { left: false, right: false, block: false }
let wantSwing = false
function input(): Input {
	return { move: keys.left && !keys.right ? -1 : keys.right && !keys.left ? 1 : 0, block: keys.block }
}
const KEYMAP: Record<string, "left" | "right" | "block" | "hit"> = { ArrowLeft: "left", KeyA: "left", ArrowRight: "right", KeyD: "right", ArrowDown: "block", KeyS: "block", KeyK: "block", ShiftLeft: "block", Space: "hit", KeyJ: "hit", ArrowUp: "hit", KeyW: "hit", Enter: "hit" }
window.addEventListener("keydown", (event) => {
	const action = KEYMAP[event.code]
	if (!action || mode === "menu") return
	event.preventDefault()
	if (action === "hit") {
		if (!event.repeat) wantSwing = true
	} else keys[action] = true
})
window.addEventListener("keyup", (event) => {
	const action = KEYMAP[event.code]
	if (action && action !== "hit") keys[action] = false
})
window.addEventListener("blur", () => Object.assign(keys, { left: false, right: false, block: false }))
function hold(id: string, key: "left" | "right" | "block") {
	const button = $(id)
	const on = (event: PointerEvent) => {
		event.preventDefault()
		keys[key] = true
		button.classList.add("down")
		button.setPointerCapture?.(event.pointerId)
	}
	const off = () => {
		keys[key] = false
		button.classList.remove("down")
	}
	button.addEventListener("pointerdown", on)
	button.addEventListener("pointerup", off)
	button.addEventListener("pointercancel", off)
	button.addEventListener("lostpointercapture", off)
}
hold("btn-left", "left")
hold("btn-right", "right")
hold("btn-block", "block")
$("btn-hit").addEventListener("pointerdown", (event) => {
	event.preventDefault()
	wantSwing = true
	sound.unlock()
})

// ---- juice helpers ----
/**
 * One line of text per fighter at a time: a new one within 0.4 s is dropped unless it matters more
 * (a splash beats a counter beats a plain hit), and the old one fades out before the new one rises.
 */
const lastFloat = new Map<string, { at: number; rank: number; kill: () => void }>()
function floater(text: string, at: { x: number; y: number }, color = "var(--gold)", size = 1, owner?: string, rank = 1) {
	const now = clock()
	if (owner) {
		const prev = lastFloat.get(owner)
		if (prev && now - prev.at < 0.4 && rank <= prev.rank) return
		prev?.kill()
	}
	let dying = -1
	const el = document.createElement("div")
	el.className = "floater"
	el.textContent = text
	el.style.color = color
	$("floaters").append(el)
	const tilt = (Math.random() - 0.5) * 18
	const dx = (Math.random() - 0.5) * 24
	if (owner) lastFloat.set(owner, { at: now, rank, kill: () => (dying = clock()) })
	tween(0.9, (p) => {
		const s = (p < 0.2 ? ease.outBack(p / 0.2) : 1) * size
		const fade = dying < 0 ? 1 : Math.max(0, 1 - (clock() - dying) / 0.12)
		el.style.transform = `translate(${at.x + dx}px, ${at.y - p * 60 - (1 - fade) * 20}px) translate(-50%, -100%) rotate(${tilt}deg) scale(${s})`
		el.style.opacity = String((p > 0.7 ? 1 - (p - 0.7) / 0.3 : 1) * fade)
	}, { easing: ease.linear, done: () => el.remove() })
}
function banner(text: string, ms = 1300) {
	const el = $("banner")
	el.hidden = false
	el.textContent = text
	el.style.animation = "none"
	void el.offsetWidth
	el.style.animation = ""
	window.clearTimeout(Number(el.dataset.timer))
	el.dataset.timer = String(window.setTimeout(() => (el.hidden = true), ms))
}
const shakeOk = () => settings().shake
function jolt(amount: number, stop = 0) {
	if (!shakeOk()) return
	shake(amount)
	if (stop) hitStop(stop)
}

// ---- hits ----
/** A pillow landed: on my page only the target's own simulation changes; everyone gets the show. */
function landed(targetId: string, byId: string) {
	const target = slots.get(targetId)
	const by = slots.get(byId)
	if (!target || !by) return
	const now = clock()
	const slippery = !!match && slipperyAt(match, now)
	let blocked = false
	let counter = false
	let fell = false
	if (!target.remote) {
		const result = takeHit(target.sim, by.sim.x, byId, now, slippery)
		blocked = result.blocked
		counter = result.counter
		fell = result.fell
		if (fell) fellOff(target)
	} else blocked = target.sim.block
	stats.hits += 1
	const power = blocked ? 0.45 : counter ? 1.5 : 1
	target.view.hit(power)
	const at = target.view.head.add(by.view.head).multiplyScalar(0.5)
	at.y -= 0.5
	arena.burst(at, power, by.view.usesKonfeti)
	arena.cheer(blocked ? 0.15 : 0.35)
	arena.jolt(blocked ? 0.2 : 0.5)
	if (blocked) sound.thud()
	else sound.bonk(counter ? 1.4 : 1)
	jolt(blocked ? 0.12 : counter ? 0.45 : 0.25, blocked ? 0.03 : counter ? 0.1 : 0.055)
	// The word rises from above the one who was hit, so two fights never write on top of each other.
	const screen = arena.project(target.view.head.add(new Vector3(0, 0.35, 0)))
	floater(blocked ? "TANGKIS!" : counter ? "KONTER!" : ["BUK!", "BAK!", "GEBUK!", "PLAK!"][Math.floor(Math.random() * 4)] ?? "BUK!", screen, blocked ? "#9ee8ff" : counter ? "#ff7a8a" : "var(--gold)", counter ? 1.3 : 1, targetId, counter ? 2 : 1)
	if (targetId === myId && !blocked && navigator.vibrate) navigator.vibrate(counter ? 60 : 30)
}

/** My fighter (or a bot) left the log. Credit goes to the last pillow, the score to the match runner. */
function fellOff(slot: Slot) {
	const by = koCredit(slot.sim, clock())
	if (mode === "solo") koToMatch(slot.id, by)
	else if (slot.id === myId) {
		net?.sendKo(by)
		if (net?.isHost) koToMatch(slot.id, by)
	}
	const standing = sims().filter((f) => !f.fallen).length
	if (standing <= 1) {
		timeScale = 0.35
		slowUntil = clock() + 0.9
		arena.punchIn(0.22)
	}
}
function koToMatch(who: string, by: string | null) {
	if (!match) return
	recordKo(match, who, by)
	bumpScore(by)
}
function splashed(id: string, x: number) {
	arena.splash(x)
	sound.splash()
	sound.cheer(1)
	jolt(0.55, 0.06)
	const slot = slots.get(id)
	floater("BYUR!", arena.project(slot ? slot.view.head : arena.camera.position), "#c9a27a", 1.5, id, 3)
	if (id === myId) banner("NYEBUR! 💦", 1200)
}

// ---- the match flow (solo: this page; party: the host's page) ----
let prevPhase = ""
let prevRound = 0
function onMatchChanged() {
	if (!match) return
	const now = clock()
	if (match.phase === "count" && (prevPhase !== "count" || prevRound !== match.round)) {
		placeForRound()
		$("round").textContent = `RONDE ${match.round}/${ROUNDS}`
		countdown()
	}
	if (match.phase === "fight" && prevPhase === "count") {
		sound.whistle(1)
		banner("GEBUK!", 900)
		sound.cheer(0.8)
	}
	if (match.phase === "end" && prevPhase === "fight") {
		sound.whistle(2)
		const winner = match.roundWinner ? slots.get(match.roundWinner) : null
		if (winner) {
			winner.view.celebrate()
			arena.party(winner.sim.x)
			banner(winner.id === myId ? "KAMU MENANG RONDE!" : `${winner.name.toUpperCase()} MENANG!`, 2200)
			sound.fanfare()
		} else banner("SERI!", 1800)
		bumpScore(match.roundWinner)
	}
	if (match.phase === "over" && prevPhase !== "over") window.setTimeout(showResults, 900)
	prevPhase = match.phase
	prevRound = match.round
	void now
	renderScores()
}

let countTimer = 0
function countdown() {
	const el = $("countdown")
	const b = el.querySelector("b") as HTMLElement
	let n = 3
	el.hidden = false
	window.clearInterval(countTimer)
	const show = () => {
		b.textContent = String(n)
		b.style.animation = "none"
		void b.offsetWidth
		b.style.animation = ""
		sound.tick(n === 1)
	}
	show()
	countTimer = window.setInterval(() => {
		n -= 1
		if (n <= 0) {
			window.clearInterval(countTimer)
			el.hidden = true
			return
		}
		show()
	}, 1000)
}

function renderScores() {
	if (!match) return
	const list = $("scores")
	list.replaceChildren(
		...match.roster.map((id) => {
			const slot = slots.get(id)
			const li = document.createElement("li")
			li.dataset.id = id
			if (id === myId) li.classList.add("me")
			if (slot?.sim.fallen) li.classList.add("out")
			li.innerHTML = '<i></i><span></span><b></b>'
			;(li.querySelector("i") as HTMLElement).style.background = slot?.color ?? "#fff"
			;(li.querySelector("span") as HTMLElement).textContent = slot?.name ?? id.slice(-4)
			;(li.querySelector("b") as HTMLElement).textContent = String(match?.scores[id] ?? 0)
			return li
		}),
	)
}
function bumpScore(id: string | null) {
	renderScores()
	if (!id) return
	const li = $("scores").querySelector(`li[data-id="${CSS.escape(id)}"]`)
	if (!li) return
	li.classList.add("bump")
	window.setTimeout(() => li.classList.remove("bump"), 250)
}

function showResults() {
	if (!match) return
	const champs = champions(match)
	const ranked = [...match.roster].sort((a, b) => (match!.scores[b] ?? 0) - (match!.scores[a] ?? 0))
	const won = champs.includes(myId)
	$("over-title").textContent = won ? (champs.length > 1 ? "Juara bareng!" : "Kamu juara!") : "Juaranya:"
	$("over-name").textContent = champs.map((id) => slots.get(id)?.name ?? id.slice(-4)).join(" & ")
	$("over-sub").textContent = won ? "Bambu ditaklukkan. Hadiahnya: sebungkus kerupuk dan rasa bangga." : "Lumpurnya enak? Ayo balas dendam!"
	$("standings").replaceChildren(
		...ranked.map((id) => {
			const li = document.createElement("li")
			if (champs.includes(id)) li.classList.add("champ")
			const name = slots.get(id)?.name ?? id.slice(-4)
			li.innerHTML = '<span class="grow"></span><small></small><span class="pts"></span>'
			;(li.querySelector(".grow") as HTMLElement).textContent = `${champs.includes(id) ? "🏆 " : ""}${name}${id === myId ? " (kamu)" : ""}`
			;(li.querySelector("small") as HTMLElement).textContent = `${match?.wins[id] ?? 0} ronde · ${match?.kos[id] ?? 0} jatuhin`
			;(li.querySelector(".pts") as HTMLElement).textContent = `${match?.scores[id] ?? 0} poin`
			return li
		}),
	)
	if (won) sound.fanfare()
	$("again").hidden = mode === "party" && !net?.isHost
	show("over")
}

// ---- screens ----
const SCREENS = ["title", "lobby", "over"]
function show(id: string | null) {
	for (const screen of SCREENS) $(screen).hidden = screen !== id
	const playing = id === null
	$("hud").hidden = !playing
	$("pad").hidden = !playing
	$("ref").hidden = !(playing && mode === "party")
	field.dataset.screen = id ?? "play"
}

function logo() {
	const words = $("title").querySelectorAll(".logo .word")
	;["PERANG", "BANTAL"].forEach((word, w) => {
		const el = words[w]
		if (!el) return
		el.replaceChildren(
			...[...word].map((letter, i) => {
				const span = document.createElement("span")
				span.className = "letter"
				span.textContent = letter
				span.style.animationDelay = `${(w * 6 + i) * 0.07}s`
				return span
			}),
		)
	})
}

function renderAccount() {
	$("account-face").style.background = me.color
	$("account-name").textContent = me.name
	const signedIn = account.status === "ok"
	$("account-sub").textContent = signedIn ? (me.username ? `@${me.username} · karaktermu ikut masuk` : "akun Plupin") : "Main sebagai tamu. Masuk supaya karaktermu ikut."
	$("account-signin").hidden = signedIn
	const edit = $<HTMLAnchorElement>("account-edit")
	edit.hidden = !signedIn
	edit.href = `${platformOrigin(GAME_ID)}/play`
}

function renderPillows() {
	$("pillows").replaceChildren(
		...PILLOWS.map(([id, color]) => {
			const button = document.createElement("button")
			button.type = "button"
			button.setAttribute("role", "radio")
			button.setAttribute("aria-checked", String(id === pillow))
			button.setAttribute("aria-label", `Bantal ${id}`)
			button.style.background = id === "kotak" ? "repeating-conic-gradient(#3d7bff 0 25%, #fff 0 50%) 0 0/14px 14px" : id === "batik" ? "radial-gradient(circle, #e8c07a 25%, #6b3b1f 30%) 0 0/10px 10px" : color
			button.addEventListener("click", () => {
				pillow = id
				try {
					localStorage.setItem("perang-bantal:pillow", id)
				} catch {}
				sound.unlock()
				sound.pop()
				renderPillows()
			})
			return button
		}),
	)
}

function renderKonfeti() {
	const use = $("konfeti-use")
	use.hidden = konfetiCount <= 0
	use.setAttribute("aria-pressed", String(konfetiOn && konfetiCount > 0))
	use.textContent = konfetiOn && konfetiCount > 0 ? "DIPAKAI ✓" : "PAKAI"
	$("konfeti-buy").textContent = `BELI · Σ${KONFETI_PRICE}`
	$("konfeti-sub").textContent = konfetiCount > 0 ? `Kamu punya ${konfetiCount}. Satu dipakai per match.` : "Pukulanmu muncrat konfeti warna-warni, satu match."
}
async function refreshKonfeti() {
	const stock = await konfetiStock()
	konfetiCount = stock.status === "ok" ? stock.count : 0
	renderKonfeti()
}
$("konfeti-use").addEventListener("click", () => {
	konfetiOn = !konfetiOn
	sound.unlock()
	sound.click()
	renderKonfeti()
})
$("konfeti-buy").addEventListener("click", async () => {
	sound.unlock()
	sound.click()
	const result = await buyKonfeti()
	if (result === "bought") {
		konfetiOn = true
		sound.fanfare()
	}
	await refreshKonfeti()
})
$("account-signin").addEventListener("click", async () => {
	sound.unlock()
	const next = await signIn()
	if (next.status !== "signin_required") useAccount(next)
})

function useAccount(next: Account) {
	account = next
	if (next.status !== "signin_required") me = next.me
	renderAccount()
	void refreshKonfeti()
}

/** Take one Konfeti for this match, if it is switched on. Never blocks the start. */
async function spendKonfeti(key: string) {
	konfetiLive = false
	if (!konfetiOn || konfetiCount <= 0) return
	const used = await useKonfeti(key)
	konfetiLive = used.ok
	konfetiCount = used.remaining
	mine()?.view.setKonfeti(konfetiLive)
	if (konfetiLive) banner("BANTAL KONFETI!", 1000)
	renderKonfeti()
}

// ---- solo ----
function startSolo() {
	sound.unlock()
	leaveParty()
	mode = "solo"
	clearSlots()
	myId = "you"
	addSlot(myId, me.name, myLook(), { mine: true })
	const picks = [...BOTS].sort(() => rand() - 0.5).slice(0, 3)
	picks.forEach(([name, color], i) => addSlot(`bot${i}`, name, { color, shape: "plup", skin: undefined, pillow: PILLOWS[(i + 1) % 4]?.[0] ?? "putih" }, { mind: brain(botLevel(difficulty, 1), myId) }))
	beginMatch([myId, "bot0", "bot1", "bot2"])
}

function beginMatch(roster: string[]) {
	match = newMatch(roster, clock())
	prevPhase = ""
	prevRound = 0
	show(null)
	sound.setMode("play")
	void spendKonfeti(`${GAME_ID}-${myId}-${Date.now()}`)
	onMatchChanged()
}

// ---- party ----
function leaveParty() {
	if (!net) return
	net.close()
	net = null
}

function startParty() {
	sound.unlock()
	leaveParty()
	mode = "party"
	match = null
	clearSlots()
	net = new Net(GAME_ID, me.name, party)
	const n = net
	show("lobby")
	renderLobby()
	n.onJoin = (seat) => {
		addSlot(seat, seat.slice(-4), { color: "#3d7bff", shape: "plup", skin: undefined, pillow: "putih" }, { remote: true })
		sendLook()
		renderLobby()
	}
	n.onLook = (seat) => {
		const remote = n.remotes.get(seat)
		const slot = slots.get(seat)
		if (!remote || !slot) return
		slot.name = remote.name
		slot.color = remote.color
		;(slot.tag.querySelector(".nm") as HTMLElement).textContent = remote.name
		slot.view.setLook({ color: remote.color, shape: remote.shape, skin: remote.skin, pillow: remote.pillow })
		renderLobby()
		renderScores()
	}
	n.onLeave = (seat) => {
		const slot = slots.get(seat)
		if (slot) {
			arena.scene.remove(slot.view.group)
			slot.view.dispose()
			slot.tag.remove()
			slots.delete(seat)
		}
		if (match && n.isHost) dropFromMatch(match, seat)
		renderLobby()
		renderScores()
	}
	n.onHost = () => renderLobby()
	// The referee's answer. Every seat sees every accepted hit, so every screen shows the same fight.
	n.onHit = ({ target, by }) => {
		if (by === myId) stats.accepted += 1
		landed(target, by)
		field.dataset.accepted = String(stats.accepted)
	}
	n.onRefused = (code) => {
		stats.refused += 1
		field.dataset.refused = String(stats.refused)
		const say = code === "out_of_range" ? "WASIT: KEJAUHAN!" : code === "cooldown" || code === "rate_limited" ? "WASIT: SABAR!" : "WASIT: TIDAK SAH"
		const slot = mine()
		if (slot) floater(say, arena.project(slot.view.head.add(new Vector3(0, 0.35, 0))), "#ff9aa6", 0.7, myId, 1)
		const ref = $("ref")
		ref.classList.add("flash")
		window.setTimeout(() => ref.classList.remove("flash"), 400)
		sound.buzz()
	}
	n.onKo = (seat, by) => {
		if (n.isHost) koToMatch(seat, by)
	}
	n.onMatch = (incoming, age) => {
		if (n.isHost) return
		const fresh = !match
		match = incoming
		match.since = clock() - age
		if (fresh) {
			prevPhase = ""
			prevRound = 0
			if (match.roster.includes(myId)) {
				show(null)
				sound.setMode("play")
				void spendKonfeti(`${GAME_ID}-${myId}-${match.roster.join("")}-${Math.round(Date.now() / 60000)}`)
			}
		}
		if (match.phase === "count" && prevPhase === "over") {
			prevPhase = ""
			show(null)
		}
		onMatchChanged()
	}
	void n.connect().then((ok) => {
		myId = n.seat
		addSlot(myId, me.name, myLook(), { mine: true })
		sendLook()
		if (!ok) $("lobby-sub").textContent = "Ruangan tidak tersambung. Coba lagi, atau main lawan bocil dulu."
		renderLobby()
	})
}

function sendLook() {
	net?.sendLook({ name: me.name, username: me.username, color: me.color, shape: me.shape, skin: me.skin, pillow })
}
window.setInterval(() => mode === "party" && sendLook(), 4000)

function renderLobby() {
	if (mode !== "party" || !net) return
	const people = [...slots.values()]
	$("lobby-sub").textContent = !net.joined ? "Menyambung ke ruangan…" : people.length > 1 ? `${people.length} pemain di pinggir kolam` : "Baru kamu di sini. Undang temanmu! (minimal 2 orang)"
	$("seats").replaceChildren(
		...people.map((slot) => {
			const li = document.createElement("li")
			li.innerHTML = '<span class="face"></span><span class="who-name"></span>'
			;(li.querySelector(".face") as HTMLElement).style.background = slot.color
			;(li.querySelector(".who-name") as HTMLElement).textContent = slot.id === myId ? `${me.name} (kamu)` : slot.name
			if (slot.id === net?.hostSeat) {
				const badge = document.createElement("span")
				badge.className = "badge"
				badge.textContent = "HOST"
				li.append(badge)
			}
			return li
		}),
		...Array.from({ length: Math.max(0, 2 - people.length) }, () => {
			const li = document.createElement("li")
			li.className = "empty"
			li.innerHTML = '<span class="face" style="background:#555"></span><span>menunggu…</span>'
			return li
		}),
	)
	const start = $<HTMLButtonElement>("lobby-start")
	start.disabled = !net.isHost || people.length < 2
	start.textContent = net.isHost ? "MULAI" : "MENUNGGU HOST…"
}

function hostStart() {
	if (!net?.isHost) return
	const roster = [myId, ...[...net.remotes.keys()]].slice(0, 4)
	beginMatch(roster)
	net.publishMatch(match as Match, 0)
}

// ---- difficulty and leaving ----
function renderDifficulty() {
	for (const button of $("difficulty").querySelectorAll<HTMLButtonElement>("button")) button.setAttribute("aria-checked", String(button.dataset.d === difficulty))
}
for (const button of $("difficulty").querySelectorAll<HTMLButtonElement>("button"))
	button.addEventListener("click", () => {
		difficulty = button.dataset.d as Difficulty
		try {
			localStorage.setItem("perang-bantal:difficulty", difficulty)
		} catch {}
		sound.unlock()
		sound.click()
		renderDifficulty()
	})
renderDifficulty()

/** Back to the Plupin lobby. The SDK has no exit call, so this is a link to the platform's own page. */
function exitToLobby() {
	leaveParty()
	const url = `${platformOrigin(GAME_ID)}/lobby`
	try {
		if (window.top && window.top !== window) window.top.location.href = url
		else location.href = url
	} catch {
		window.open(url, "_top")
	}
}
for (const id of ["quit", "over-exit", "set-exit", "title-exit"]) $(id).addEventListener("click", () => {
	sound.click()
	if (id === "quit" && mode !== "menu") {
		$("settings").hidden = false
		return
	}
	exitToLobby()
})
/** The settings panel doubles as the pause menu: a solo match stops while it is open. */
const paused = () => mode === "solo" && !$("settings").hidden

// ---- buttons ----
$("play-solo").addEventListener("click", () => withHelp(startSolo))
$("play-party").addEventListener("click", () => withHelp(startParty))
$("lobby-start").addEventListener("click", hostStart)
$("lobby-back").addEventListener("click", toTitle)
$("to-title").addEventListener("click", toTitle)
$("again").addEventListener("click", () => {
	sound.click()
	if (mode === "solo") startSolo()
	else hostStart()
})
$("invite").addEventListener("click", async () => {
	const url = new URL(location.href)
	url.search = party ? `?p=${party}` : ""
	try {
		if (navigator.share) await navigator.share({ title: "Perang Bantal", text: "Sini perang bantal sama aku! Yang nyebur traktir es.", url: url.toString() })
		else {
			await navigator.clipboard.writeText(url.toString())
			$("invite").textContent = "LINK DISALIN ✓"
		}
	} catch {
		// share sheet dismissed
	}
})
$("open-help").addEventListener("click", () => ($("help").hidden = false))
let afterHelp: (() => void) | null = null
$("close-help").addEventListener("click", () => {
	$("help").hidden = true
	updateSettings({ tutorialDone: true })
	sound.unlock()
	const next = afterHelp
	afterHelp = null
	next?.()
})
function withHelp(next: () => void) {
	sound.unlock()
	sound.click()
	if (settings().tutorialDone) return next()
	afterHelp = next
	$("help").hidden = false
}
function toTitle() {
	leaveParty()
	mode = "menu"
	match = null
	clearSlots()
	sound.setMode("menu")
	$("countdown").hidden = true
	show("title")
	void refreshKonfeti()
}

// settings panel
$("open-settings").addEventListener("click", () => ($("settings").hidden = false))
new MutationObserver(() => ($("settings-title").textContent = mode === "menu" ? "Pengaturan" : "Jeda")).observe($("settings"), { attributes: true, attributeFilter: ["hidden"] })
$("close-settings").addEventListener("click", () => ($("settings").hidden = true))
$("set-replay").addEventListener("click", () => {
	$("settings").hidden = true
	$("help").hidden = false
})
$("set-quit").addEventListener("click", () => {
	$("settings").hidden = true
	toTitle()
})
$<HTMLInputElement>("set-music").addEventListener("input", (e) => updateSettings({ music: Number((e.target as HTMLInputElement).value) / 100 }))
$<HTMLInputElement>("set-sfx").addEventListener("input", (e) => updateSettings({ sfx: Number((e.target as HTMLInputElement).value) / 100 }))
$<HTMLInputElement>("set-shake").addEventListener("change", (e) => updateSettings({ shake: (e.target as HTMLInputElement).checked }))
for (const button of $("set-quality").querySelectorAll<HTMLButtonElement>("button")) button.addEventListener("click", () => updateSettings({ quality: button.dataset.q as never }))
onSettings((s) => {
	$<HTMLInputElement>("set-music").value = String(Math.round(s.music * 100))
	$<HTMLInputElement>("set-sfx").value = String(Math.round(s.sfx * 100))
	$<HTMLInputElement>("set-shake").checked = s.shake
	for (const button of $("set-quality").querySelectorAll<HTMLButtonElement>("button")) button.setAttribute("aria-checked", String(button.dataset.q === s.quality))
	sound.setVolumes(s.music, s.sfx)
	arena.setQuality(s.quality)
})
$("mute").addEventListener("click", () => {
	sound.unlock()
	sound.setMuted(!sound.muted)
	$("mute").classList.toggle("off", sound.muted)
})
$("mute").classList.toggle("off", sound.muted)
sound.onUnlock = () => {
	sound.startMusic(mode === "menu" ? "menu" : "play")
	$("music-pill").hidden = true
}
$("music-pill").addEventListener("click", () => sound.unlock())
window.addEventListener("pointerdown", () => sound.unlock(), { once: true })

// ---- the loop ----
let last = clock()
function frame() {
	requestAnimationFrame(frame)
	const real = clock()
	let dt = Math.min(0.05, real - last)
	last = real
	if (timeScale < 1 && real > slowUntil) timeScale = 1
	const frozen = consumeFreeze(dt)
	dt *= timeScale
	if (frozen) dt *= 0.08
	const now = real
	updateTweens(dt)
	net?.sample(performance.now())
	if (paused()) {
		last = clock()
		if (match) match.since += dt
		arena.render(0, real)
		return
	}
	if (match) simulate(dt, now)
	else wantSwing = false
	sendPose(now)
	frameCamera()
	arena.render(dt, real)
	drawTags()
}

function simulate(dt: number, now: number) {
	if (!match) return
	const fight = match.phase === "fight"
	const slippery = slipperyAt(match, now)
	const all = sims()
	// Remotes: their poses are the truth for where they are.
	if (net) {
		for (const [seat, remote] of net.remotes) {
			const slot = slots.get(seat)
			if (!slot) continue
			const pose = remote.pose
			slot.sim.x = pose.p[0]
			slot.sim.wobble = pose.w
			slot.sim.block = pose.b === 1
			slot.sim.fallen = pose.f === 1
			slot.sim.face = pose.ry >= 0 ? 1 : -1
			if (pose.s !== slot.seenSwing) {
				if (pose.s > slot.seenSwing && match.phase === "fight") {
					slot.view.swing()
					slot.sim.swinging = true
					slot.sim.swingAt = now
					sound.whoosh()
				}
				slot.seenSwing = pose.s
			}
			if (slot.sim.swinging && now - slot.sim.swingAt > WINDUP + 0.1) slot.sim.swinging = false
			slot.view.setKonfeti(pose.k === 1)
		}
	}
	for (const slot of slots.values()) {
		if (slot.remote || !match.roster.includes(slot.id)) continue
		const f = slot.sim
		let control: Input = { move: 0, block: false }
		let swingNow = false
		if (slot.id === myId) {
			control = input()
			swingNow = wantSwing
		} else if (slot.mind) {
			const decided = think(f, slot.mind, all, now, rand)
			control = decided
			swingNow = decided.swing
		}
		faceNearest(f, all)
		if (fight) {
			if (swingNow && swing(f, now)) {
				slot.view.swing()
				sound.whoosh()
				if (slot.id === myId) swings += 1
			}
			const before = f.x
			const fell = step(f, control, dt, slippery)
			;(slot as Slot & { moving?: boolean }).moving = Math.abs(f.x - before) > 0.002 && control.move !== 0
			if (fell) fellOff(slot)
			if (f.swinging && now - f.swingAt >= WINDUP) {
				f.swinging = false
				const target = swingTarget(f, all)
				if (!target) f.whiffAt = now
				if (target) {
					const targetSlot = slots.get(target.id)
					if (mode === "party" && targetSlot?.remote) {
						stats.claims += 1
						field.dataset.claims = String(stats.claims)
						net?.claimHit(target.id)
					} else landed(target.id, slot.id)
				}
			}
		}
	}
	wantSwing = false
	const coolBtn = $("btn-hit")
	const me_ = mine()
	coolBtn.classList.toggle("cool", !!me_ && !canSwing(me_.sim, now))

	// Views
	for (const slot of slots.values()) {
		const inMatch = match.roster.includes(slot.id)
		slot.view.group.visible = inMatch
		slot.tag.hidden = !inMatch
		if (!inMatch) continue
		const moving = slot.remote ? Math.abs(slot.view.group.position.x - slot.sim.x) > 0.01 : !!(slot as Slot & { moving?: boolean }).moving
		slot.view.update(dt, now, { x: slot.sim.x, wobble: slot.sim.wobble, block: slot.sim.block, fallen: slot.sim.fallen, face: slot.sim.face, moving })
	}


	// The match clock runs on one page only.
	const runner = mode === "solo" || !!net?.isHost
	if (slippery && !wasSlippery) {
		banner("BAMBUNYA DIOLESI OLI!", 1600)
		sound.slip()
		arena.setSlick(true)
	}
	if (runner) {
		const standing = match.roster.filter((id) => !slots.get(id)?.sim.fallen)
		const wobble = Object.fromEntries(match.roster.map((id) => [id, slots.get(id)?.sim.wobble ?? 0]))
		const events = advance(match, now, standing, wobble, wasSlippery)
		if (events.length > 0) {
			onMatchChanged()
			net?.publishMatch(match, now - match.since)
		} else if (net && now - lastPublish > 1) {
			lastPublish = now
			net.publishMatch(match, now - match.since)
		}
	}
	wasSlippery = slippery
	const left = Math.ceil(phaseLeft(match, now))
	const clockEl = $("clock")
	clockEl.textContent = match.phase === "fight" ? String(left) : match.phase === "count" ? "SIAP" : "-"
	clockEl.classList.toggle("urgent", match.phase === "fight" && left <= 8)
	field.dataset.phase = match.phase
	field.dataset.round = String(match.round)
	if (me_) {
		field.dataset.x = me_.sim.x.toFixed(2)
		field.dataset.wobble = String(Math.round(me_.sim.wobble))
		field.dataset.fallen = String(me_.sim.fallen)
	}
	field.dataset.hits = String(stats.hits)
}

/** My pose to the room, in the lobby too (that is how the others learn I am here). The referee measures reach between these. */
function sendPose(now: number) {
	const slot = mine()
	if (!net || !slot || now - lastPose < 1 / POSE_HZ) return
	lastPose = now
	const f = slot.sim
	const pose: Pose = { p: [f.x, 0, 0], ry: f.face, v: 0, w: Math.round(f.wobble), b: f.block ? 1 : 0, f: f.fallen ? 1 : 0, s: swings, k: konfetiLive ? 1 : 0 }
	net.sendPose(pose)
}

function frameCamera() {
	const standing = [...slots.values()].filter((s) => match?.roster.includes(s.id) && !s.sim.fallen)
	if (!match || standing.length === 0) return arena.frame(-3.5, 3.5)
	const xs = standing.map((s) => s.sim.x)
	arena.frame(Math.min(...xs), Math.max(...xs))
}

function drawTags() {
	for (const slot of slots.values()) {
		if (slot.tag.hidden) continue
		const at = arena.project(slot.view.head)
		slot.tag.style.transform = `translate(${at.x}px, ${at.y}px) translate(-50%, -100%)`
		slot.tag.classList.toggle("out", slot.sim.fallen)
		const bar = slot.tag.querySelector(".wob i") as HTMLElement
		const w = slot.sim.wobble
		bar.style.width = `${Math.min(100, w)}%`
		bar.className = w > 66 ? "hot" : w > 33 ? "mid" : ""
	}
}

// ---- boot ----
const fitScreen = () => {
	arena.resize()
	setFighterScale(window.innerWidth / Math.max(1, window.innerHeight) < 0.8)
}
window.addEventListener("resize", fitScreen)
fitScreen()
logo()
renderPillows()
renderKonfeti()
arena.resize()
show("title")
requestAnimationFrame(frame)
// A quiet demo behind the title: two bocil going at it, so the first screen already moves.
function titleDemo() {
	if (mode !== "menu" || slots.size > 0) return
	addSlot("demo0", "Ucup", { color: "#ff8a4c", shape: "plup", skin: undefined, pillow: "merah" }, { mind: brain(0.5) })
	addSlot("demo1", "Siti", { color: "#ff6f91", shape: "plup", skin: undefined, pillow: "kotak" }, { mind: brain(0.5) })
	for (const slot of slots.values()) slot.tag.hidden = true
}
void loadAccount().then((next) => {
	useAccount(next.status === "signin_required" ? { status: "signin_required" } : next)
	if (party) withHelp(startParty)
})
void titleDemo
export {}
