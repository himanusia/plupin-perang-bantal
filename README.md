# Perang Bantal

The second official Plupin example game: a 17-an pillow fight in 3D. Two to four Plups stand on a
bamboo log over a mud pond and hit each other with pillows. Every hit makes the target wobble; full
wobble, or a knock past the end of the log, and it is **BYUR!** into the mud. The last one standing
wins the round (+3), every knock-out counts (+1), three rounds a match. Hold **TAHAN** to block a
hit from the front; hit someone mid wind-up for a **KONTER**. After 20 seconds the log is oiled.

Solo is you against three village kids (bots). In a party every page runs its own fighter and **the
room referees every hit**.

It is an example first: it shows the Plupin features Warung Desa does not, each in one file.

## What it shows

| Where | What it shows |
| --- | --- |
| `src/net.ts` | **`room.claim()`, server-refereed hits.** A page never says "I hit you": it relays its own pose and claims `{ kind: "reach", target, weapon: "bantal" }`. The room checks both seats' last two seconds of poses, the range and the cooldown, then answers everyone with `damage` or the attacker with an `error` code (`out_of_range` shows as *WASIT: KEJAUHAN!*). Only an accepted hit moves a fighter |
| `plupin.json` `referee` | the referee's numbers: one weapon `bantal` (range 2.6 m, cooldown 380 ms), the body size, and a very large `defaultHp` so a seat is never permanently `down`: wobble and rounds are the game's own rules, the room only decides whether a hit happened |
| `src/shop.ts` | **a consumable and `consume()`.** The Konfeti pillow (Σ5, `kind: "consumable"`) is one match of confetti instead of feathers. The count is read back with `getEntitlements`; at the start of a match one is taken with `consume(sku, { key })`, the key naming that match so a retry never takes two. Cosmetic only |
| `src/rules.ts` | the fight and the match as pure functions (`now` in, seeded bots), 14 tests |
| `src/fighter.ts` | Plup from `@plupin/character` (`createPlup`) holding a pillow on the arm bone: wind-up and smash poses, block, wobble flail, squash-and-stretch, a flying fall |
| `src/arena.ts` | the toon-shaded village field: mud pond, log, bunting, flags, the cheering neighbours, a camera that frames whoever is still standing on any screen |
| `src/fx.ts`, `src/audio.ts` | juice (particles, shake, hit-stop, slow motion on the last knock-out) and a synthesised march, whoosh, bonk, splash and whistle: no audio files |
| `src/account.ts` | `getPlayer`/`connectPlayer`: your Plupin character plays; signed out you play as a guest |

The host (elected by the room, the `host` event) runs only the match clock and the score. A hit is
never the host's decision.

## Play and test

```bash
bun install
bun test src
bun run typecheck
bun run build
bunx @plupin/cli dev dist --port 47312   # the production room, locally: claims are refereed here too
```

The field exposes `data-phase`, `data-round`, `data-x`, `data-wobble`, `data-fallen`, `data-hits`,
`data-claims`, `data-accepted` and `data-refused` so a test can play the game the way a person would.

## Controls

← → (A/D) walk · Space/J hit · ↓/K hold to block. On a phone: the arrow buttons, **TAHAN** and **GEBUK!**.
