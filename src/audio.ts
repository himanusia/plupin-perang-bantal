/**
 * Sound, made in the browser: a looping marimba-and-shaker tune and the effects, all synthesised with
 * the Web Audio API, so the game ships no audio files and weighs what it weighs. The context starts
 * on the first tap (browsers refuse earlier); a mute switch is remembered.
 */

// A pentatonic scale (C D E G A), so any note over any chord is pleasant.
const SCALE = [0, 2, 4, 7, 9]
const hz = (semitonesFromA4: number) => 440 * 2 ** (semitonesFromA4 / 12)
const note = (degree: number, octave = 0) => {
	const step = SCALE[((degree % 5) + 5) % 5] ?? 0
	// C4 is -9 from A4.
	return hz(-9 + step + Math.floor(degree / 5) * 12 + octave * 12)
}

// Two bars of melody as scale degrees (null = rest), over a four-chord bass.
// An original village-band march: bright, bouncy, in two.
const MELODY: (number | null)[] = [5, null, 5, 7, 9, null, 7, 5, 6, null, 7, null, 5, null, null, null, 7, null, 7, 9, 10, null, 9, 7, 8, 9, 7, 6, 5, null, null, null]
const BASS = [-21, -16, -14, -16]

class Sound {
	private ctx: AudioContext | null = null
	private master: GainNode | null = null
	private noise: AudioBuffer | null = null
	private timer = 0
	private nextStep = 0
	private step = 0
	/** Everything off: the corner button. Volumes live in settings. */
	muted = (() => {
		try {
			return localStorage.getItem("perang-bantal:mute") === "1"
		} catch {
			return false
		}
	})()
	private musicGain: GainNode | null = null
	private sfxGain: GainNode | null = null
	private musicVolume = 0.7
	private sfxVolume = 0.9
	private mode: "menu" | "play" = "menu"
	/** Whether the browser has let us make sound yet. */
	get unlocked(): boolean {
		return this.ctx !== null && this.ctx.state === "running"
	}
	private tempo = 104
	private playing = false

	/** Call from a tap: starts (or resumes) the audio context. */
	unlock() {
		if (!this.ctx) {
			const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
			if (!Ctx) return
			this.ctx = new Ctx()
			this.master = this.ctx.createGain()
			this.master.gain.value = this.muted ? 0 : 0.8
			this.master.connect(this.ctx.destination)
			this.musicGain = this.ctx.createGain()
			this.sfxGain = this.ctx.createGain()
			this.musicGain.gain.value = this.musicVolume
			this.sfxGain.gain.value = this.sfxVolume
			this.musicGain.connect(this.master)
			this.sfxGain.connect(this.master)
			const length = this.ctx.sampleRate
			this.noise = this.ctx.createBuffer(1, length, this.ctx.sampleRate)
			const data = this.noise.getChannelData(0)
			for (let i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1
		}
		if (this.ctx.state === "suspended") void this.ctx.resume().then(() => this.onUnlock?.())
		else this.onUnlock?.()
	}

	/** Called once the browser lets sound start: the game starts the tune from here. */
	onUnlock: (() => void) | null = null

	setVolumes(music: number, sfx: number) {
		this.musicVolume = music
		this.sfxVolume = sfx
		if (this.ctx && this.musicGain && this.sfxGain) {
			this.musicGain.gain.setTargetAtTime(music, this.ctx.currentTime, 0.05)
			this.sfxGain.gain.setTargetAtTime(sfx, this.ctx.currentTime, 0.05)
		}
	}

	setMuted(value: boolean) {
		this.muted = value
		try {
			localStorage.setItem("perang-bantal:mute", value ? "1" : "0")
		} catch {
			// no storage: the switch still works for this visit
		}
		if (this.master && this.ctx) this.master.gain.setTargetAtTime(value ? 0 : 0.8, this.ctx.currentTime, 0.05)
	}

	private tone(freq: number, start: number, length: number, type: OscillatorType, volume: number, slideTo?: number, music = false) {
		const bus = music ? this.musicGain : this.sfxGain
		if (!this.ctx || !bus) return
		const osc = this.ctx.createOscillator()
		const gain = this.ctx.createGain()
		osc.type = type
		osc.frequency.setValueAtTime(freq, start)
		if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, start + length)
		gain.gain.setValueAtTime(0.0001, start)
		gain.gain.exponentialRampToValueAtTime(volume, start + 0.008)
		gain.gain.exponentialRampToValueAtTime(0.0001, start + length)
		osc.connect(gain).connect(bus)
		osc.start(start)
		osc.stop(start + length + 0.05)
	}

	private burst(start: number, length: number, volume: number, filter: BiquadFilterType, freq: number, sweepTo?: number, music = false) {
		const bus = music ? this.musicGain : this.sfxGain
		if (!this.ctx || !bus || !this.noise) return
		const source = this.ctx.createBufferSource()
		source.buffer = this.noise
		const biquad = this.ctx.createBiquadFilter()
		biquad.type = filter
		biquad.frequency.setValueAtTime(freq, start)
		if (sweepTo) biquad.frequency.exponentialRampToValueAtTime(sweepTo, start + length)
		const gain = this.ctx.createGain()
		gain.gain.setValueAtTime(volume, start)
		gain.gain.exponentialRampToValueAtTime(0.0001, start + length)
		source.connect(biquad).connect(gain).connect(bus)
		source.start(start)
		source.stop(start + length + 0.05)
	}

	// ---- the tune ----
	private schedule() {
		if (!this.ctx) return
		const stepLength = 60 / this.tempo / 2
		const calm = this.mode === "menu"
		while (this.nextStep < this.ctx.currentTime + 0.15) {
			const at = this.nextStep
			const degree = MELODY[this.step % MELODY.length]
			if (degree != null) {
				// A kalimba-ish pluck: a sine and its octave, quick decay. The menu tune is softer and rounder.
				this.tone(note(degree), at, calm ? 0.6 : 0.42, "sine", calm ? 0.09 : 0.1, undefined, true)
				if (!calm) this.tone(note(degree, 1), at, 0.18, "triangle", 0.035, undefined, true)
			}
			if (this.step % 8 === 0) this.tone(hz(BASS[(this.step / 8) % BASS.length] ?? -14), at, 1.1, "triangle", calm ? 0.1 : 0.12, undefined, true)
			if (!calm && this.step % 4 === 0) this.tone(70, at, 0.14, "sine", 0.16, 40, true)
			if (!calm && this.step % 2 === 1) this.burst(at, 0.05, 0.05, "highpass", 6000, undefined, true)
			// Marching snare on the off-beats, a roll every fourth bar.
			if (!calm && this.step % 4 === 2) this.burst(at, 0.09, 0.09, "bandpass", 1800, undefined, true)
			if (!calm && this.step % 32 >= 28) this.burst(at + stepLength / 2, 0.05, 0.05, "bandpass", 1900, undefined, true)
			// A held pad under the menu tune, so the title does not feel empty.
			if (calm && this.step % 16 === 0) {
				for (const offset of [0, 4, 7]) this.tone(hz(-21 + offset), at, 2.6, "sine", 0.045, undefined, true)
			}
			this.step += 1
			this.nextStep += stepLength
		}
	}

	/** The tune for the title and the waiting room (calm), or for the shift (full). */
	startMusic(mode: "menu" | "play" = "play", tempo = mode === "menu" ? 92 : 124) {
		this.mode = mode
		this.tempo = tempo
		if (!this.ctx || this.playing) return
		this.playing = true
		this.nextStep = this.ctx.currentTime + 0.05
		this.step = 0
		this.timer = window.setInterval(() => this.schedule(), 40)
	}

	/** Switch between the menu tune and the shift tune without a gap: the next step just reads the mode. */
	setMode(mode: "menu" | "play", tempo = mode === "menu" ? 92 : 124) {
		this.mode = mode
		this.tempo = tempo
	}

	/** Faster for the last seconds. */
	setTempo(tempo: number) {
		this.tempo = tempo
	}

	stopMusic() {
		this.playing = false
		window.clearInterval(this.timer)
	}

	// ---- effects ----
	private at() {
		return this.ctx ? this.ctx.currentTime : 0
	}
	click() {
		this.tone(620, this.at(), 0.07, "square", 0.05, 420)
	}
	pick(index = 0) {
		const t = this.at()
		this.tone(note(5 + index * 2), t, 0.12, "triangle", 0.12)
		this.burst(t, 0.06, 0.06, "bandpass", 2200)
	}
	sizzleStart() {
		const t = this.at()
		this.burst(t, 0.7, 0.14, "bandpass", 3500, 1800)
		this.tone(160, t, 0.12, "sine", 0.14, 90)
	}
	ready() {
		const t = this.at()
		this.tone(hz(15), t, 0.5, "sine", 0.16)
		this.tone(hz(19), t + 0.001, 0.5, "sine", 0.1)
		this.tone(hz(27), t + 0.001, 0.4, "sine", 0.05)
	}
	toss() {
		const t = this.at()
		this.burst(t, 0.18, 0.1, "bandpass", 900, 3200)
	}
	coin(rise = 0) {
		const t = this.at()
		this.tone(note(10 + rise), t, 0.09, "square", 0.07)
		this.tone(note(15 + rise), t + 0.07, 0.22, "square", 0.07)
	}
	serve() {
		const t = this.at()
		this.burst(t, 0.22, 0.09, "bandpass", 600, 2600)
		this.coin()
		this.tone(note(12), t + 0.13, 0.3, "triangle", 0.09)
	}
	wrong() {
		const t = this.at()
		this.tone(150, t, 0.3, "sawtooth", 0.12, 70)
		this.tone(110, t + 0.04, 0.3, "square", 0.07, 55)
	}
	left() {
		const t = this.at()
		this.tone(note(4), t, 0.18, "triangle", 0.12, note(1))
		this.tone(note(1), t + 0.16, 0.3, "triangle", 0.12, note(-2))
	}
	tick(final = false) {
		this.tone(final ? 1100 : 800, this.at(), 0.05, "square", final ? 0.09 : 0.05)
	}
	start() {
		const t = this.at()
		;[0, 2, 4, 7].forEach((degree, i) => this.tone(note(degree + 5), t + i * 0.08, 0.2, "triangle", 0.12))
	}
	star(index: number) {
		const t = this.at()
		this.tone(note(7 + index * 2), t, 0.5, "triangle", 0.15)
		this.tone(note(7 + index * 2, 1), t, 0.4, "sine", 0.08)
	}
	fanfare() {
		const t = this.at()
		;[0, 2, 4, 7, 9, 12].forEach((degree, i) => this.tone(note(degree + 5), t + i * 0.09, 0.35, "triangle", 0.13))
	}
	/** A bright rising arpeggio: a teammate helped, or a team order was finished. */
	team(step = 0) {
		const t = this.at()
		;[0, 2, 4, 7].forEach((degree, i) => this.tone(note(degree + 7 + step), t + i * 0.06, 0.22, "triangle", 0.1))
		this.burst(t, 0.2, 0.05, "highpass", 5000)
	}
	rush() {
		const t = this.at()
		;[0, 0, 4, 4, 7].forEach((degree, i) => this.tone(note(degree + 5), t + i * 0.1, 0.16, "square", 0.08))
	}
	pop() {
		this.tone(420, this.at(), 0.1, "sine", 0.1, 800)
	}
	/** A pillow cutting the air. */
	whoosh() {
		this.burst(this.at(), 0.16, 0.11, "bandpass", 700, 2600)
	}
	/** A pillow landing: a soft thump with a papery top. Bigger for a counter. */
	bonk(power = 1) {
		const t = this.at()
		this.tone(150 + Math.random() * 30, t, 0.16, "sine", 0.22 * power, 55)
		this.burst(t, 0.12, 0.12 * power, "lowpass", 1400, 300)
		this.burst(t + 0.01, 0.08, 0.05, "highpass", 4000)
	}
	/** A hit taken on a raised pillow: duller and shorter. */
	thud() {
		const t = this.at()
		this.tone(110, t, 0.1, "sine", 0.16, 70)
		this.burst(t, 0.07, 0.07, "lowpass", 800)
	}
	/** Into the mud: a heavy splat and a sloppy gurgle. */
	splash() {
		const t = this.at()
		this.burst(t, 0.6, 0.3, "lowpass", 1800, 200)
		this.tone(90, t, 0.35, "sine", 0.25, 40)
		for (let i = 0; i < 4; i += 1) this.tone(300 + Math.random() * 300, t + 0.2 + i * 0.08, 0.06, "sine", 0.06, 120)
	}
	/** The referee's whistle. Two short blasts for the end of a round. */
	whistle(times = 1) {
		const t = this.at()
		for (let i = 0; i < times; i += 1) {
			const at = t + i * 0.28
			this.tone(2900, at, 0.22, "sine", 0.1, 2750)
			this.tone(2950, at, 0.22, "square", 0.02, 2800)
		}
	}
	/** The crowd on the far bank. */
	cheer(amount = 1) {
		const t = this.at()
		this.burst(t, 0.9 * amount + 0.3, 0.1 * amount, "bandpass", 1100, 1600)
		this.burst(t + 0.05, 0.8 * amount + 0.2, 0.06 * amount, "bandpass", 2200, 1500)
	}
	/** The room refused a claim: a small dry buzz. */
	buzz() {
		this.tone(140, this.at(), 0.12, "square", 0.05, 120)
	}
	/** The log was oiled. */
	slip() {
		const t = this.at()
		this.tone(500, t, 0.4, "triangle", 0.1, 160)
		this.burst(t, 0.3, 0.06, "highpass", 3000, 8000)
	}
}

export const sound = new Sound()
