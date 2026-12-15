// Onboard's bridge to the Liquid Glass kit (vendor/liquid-glass, copied verbatim, MIT).
//
// The app is plain JS that rebuilds its screens from HTML strings every second. The kit is React.
// One React root (in a hidden element) renders every piece of glass as a portal into the app's own
// elements: `GlassLayer` (the kit's building block, documented for "your own markup") into each
// element marked `data-lg="<kind>"`, and the kit's `Switch` and `GlassDialog` where the app asks.
// React never touches the per-second text: it only owns the glass canvas inside each host.
//
//   GLASS.sync()          mount glass on new hosts, drop it from hosts that left the page, put
//                         back a canvas an innerHTML took away (runs by itself on DOM changes)
//   GLASS.pulse(host)     the host's glass swells once (GlassLayer's `pulse`)
//   GLASS.light(host)     the host's glass lights at its centre (`lightGlass`)
//   GLASS.confirm(q)      a GlassDialog alert, resolves true / false
//   GLASS.state()         numbers for tests and the perf script
//
// Kinds and their props live in KINDS below: only documented GlassLayer props (material, tint,
// blur, swell, pull, slack, live, optics) are used.

import { createElement, Fragment, memo, useSyncExternalStore, type ReactElement } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'

import { getGlassEngine, LIGHT } from './vendor/liquid-glass/engine'
import { GlassLayer, lightGlass, type GlassLayerProps, type GlassOptics } from './vendor/liquid-glass/glass-layer'
import { GlassBadge } from './vendor/liquid-glass/glass-badge'
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogClose,
  GlassDialogTitle,
  createConfirm,
} from './vendor/liquid-glass/glass-dialog'

declare global {
  interface Window {
    GLASS: unknown
    LOG?: (kind: string, data: unknown) => void
  }
}

// ---------------------------------------------------------------------------------------------
// The looks. GlassCard's optics are not exported, so the card kind writes the same values through
// GlassLayer's documented `optics` (see glass-card.tsx, CARD_OPTICS and DARK), with the light left
// on: a card here is pressable (it opens the trip), so it answers a press like a button does.
const CARD: GlassOptics = {
  bendMode: 'radial',
  borderColor: '#000000',
  borderAlpha: 0,
  borderWidth: 0.95,
  outlineColor: '#000000',
  outlineAlpha: 0,
  outlineWidth: 0.1,
  frostMix: 1,
  frostEdge: 1,
  saturation: 1.5,
  refraction: 1,
  bendDepth: 0.7,
  bendCurve: 12,
  dispersion: 0,
  magnify: 0,
  shadow: 0,
  dark: { tintColor: '#282828', borderColor: '#ffffff', borderAlpha: 0.45, outlineColor: '#000000', outlineAlpha: 0.17 },
}
// Cards: the kit's bezel bend (Glisse's; the card's radial one splits no colour), with the colour split pushed up so
// the white line behind turns prismatic where the rim bends it; frost and tint keep the middle, where the text is, calm.
const PRISM = (tint: number): GlassOptics => ({ ...CARD, bendMode: 'bezel', bendDepth: 0.22, refraction: 2.6, dispersion: 4, rimShine: 0.9, rim: 2, rimWidth: 1.3, fresnel: 1.6, caustic: 2, mirror: 2, frostEdge: 0.3, dark: { ...CARD.dark, tint } })
const dark = (tint: number): GlassOptics['dark'] => ({ tintColor: '#101012', tint })

type Kind = { props: GlassLayerProps; slow?: boolean }
// tint on a dark page is the share of near-black laid over what the glass bends: low enough that
// the bend shows, high enough that white text keeps its contrast over the brightest light behind.
const KINDS: Record<string, Kind> = {
  // GlassButton's own glass (clear, swells, pulls): the top buttons, map buttons.
  btn: { props: { material: 'clear', tint: 0.5, optics: { dark: dark(0.5), bendMode: 'bezel', bendDepth: 0.6, refraction: 2, dispersion: 2.5, rimShine: 0.45, rim: 1.4, mirror: 1.3 } } },
  // A small round button over a map: same glass, a little more tint (the map is busy behind it).
  mapbtn: { props: { material: 'clear', tint: 0.55, optics: { dark: dark(0.55) } }, slow: true },
  // The slider's knob: a clear lens that bends the names and arrows it passes.
  knob: { props: { material: 'clear', tint: 0, swell: false, pull: false, slack: { x: 200, fixedWidth: true }, optics: { dark: { tint: 0 }, bendMode: 'bezel', bendDepth: 0.9, refraction: 1.6, dispersion: 3, zoom: 1.08, rimShine: 0.55, rim: 1.4, mirror: 1.4 } } },
  // The slider's track: a surface (does not swell), clear, frosted a little.
  track: { props: { material: 'clear', tint: 0.42, blur: 2, swell: false, optics: { dark: dark(0.42), bendMode: 'bezel', bendDepth: 0.45, refraction: 2, dispersion: 2.5, rimShine: 0.4, rim: 1.4, mirror: 1.3 } } },
  // Cards that open something: card glass, a surface (the kit's soft light of a press; the app's own press scale
  // stays). As a button its press flash washed the white text out over the green and blue light.
  // Clear, not frosted: what is behind stays a sharp line that the rim bends. A dark tint, not a blur, keeps the text readable.
  card: { props: { material: 'clear', tint: 0.66, blur: 0.6, swell: false, optics: { ...PRISM(0.66), frostMix: 0.25, frostEdge: 0, bendDepth: 0.34, refraction: 3, dark: { ...CARD.dark, tintColor: '#060608', tint: 0.66 } } } },
  // A card that holds still (the exit guide, the ride footer).
  panel: { props: { material: 'clear', tint: 0.55, blur: 3, swell: false, optics: PRISM(0.55) } },
  // A panel over a moving map: a picture of the map is taken only when it rests.
  mappanel: { props: { material: 'clear', tint: 0.6, blur: 6, swell: false, optics: { ...CARD, dark: { ...CARD.dark, tint: 0.6 } } }, slow: true },
  // Surfaces that rise over the page (the location card, sheets): the dialog pane's glass.
  pane: { props: { material: 'clear', tint: 0.42, blur: 5, swell: false, slack: { y: 160 }, optics: PRISM(0.42) } },
  sheet: { props: { material: 'clear', tint: 0.66, blur: 10.25, swell: false, slack: { y: 900 }, optics: { ...CARD, dark: { ...CARD.dark, tint: 0.66 } } } },
  // Rapido: a drop of yellow glass, swells and pulls like gel under the finger.
  cab: { props: { material: 'tinted', optics: { rim: 2, rimWidth: 1.4, fresnel: 1.6, caustic: 2, reflection: 1.6, bevel: 1.5, shadow: 1.2 } } },
  // A white button stays white: tinted glass takes the host's own background colour.
  solid: { props: { material: 'tinted' } },
}

// Only these run on the engine: they have something behind them to bend. Every other kind (buttons, slider, panels, sheets) lies on
// near-black, where the engine drew a rim the CSS draws too, at four times the cost of the rest of the app together; and a button
// whose page was covered mid-press kept its swollen outline.
const ENGINE = new Set(['card', 'cab'])

// ---------------------------------------------------------------------------------------------
type Island = {
  id: number
  host: HTMLElement
  kind: string
  /** What the portal renders into (the host for a layer, a box of ours for a component). */
  box: HTMLElement
  el: ReactElement
  /** The canvas GlassLayer put into the host: put back when an innerHTML took it away. */
  canvas: HTMLCanvasElement | null
  pulse: number
  /** Held still: the glass is off (GlassLayer `disabled`) and the host's CSS look shows, while it moves. */
  held: boolean
}

let ids = 0
const islands = new Map<HTMLElement, Island>()
const extra = new Map<number, { box: HTMLElement; el: ReactElement }>()
let version = 0
const listeners = new Set<() => void>()
const emit = () => {
  version++
  for (const l of listeners) l()
}

const Portal = memo(function Portal({ el, box }: { el: ReactElement; box: HTMLElement; v: unknown }) {
  return createPortal(el, box)
})

function Root() {
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => version,
  )
  const kids: ReactElement[] = []
  for (const i of islands.values()) kids.push(createElement(Portal, { key: `i${i.id}`, el: i.el, box: i.box, v: i.el }))
  for (const [id, e] of extra) kids.push(createElement(Portal, { key: `e${id}`, el: e.el, box: e.box, v: e.el }))
  return createElement(Fragment, null, ...kids)
}

let root: ReturnType<typeof createRoot> | null = null
let engineAt: unknown = null
let off = false
let level = 0
const stats = { mounts: 0, unmounts: 0, heals: 0, remounts: 0, syncs: 0 }

const log = (data: unknown) => {
  try {
    window.LOG?.('glass', data)
  } catch {
    // logging never breaks the glass
  }
}

/** Something moves behind the cards right now: their glass follows it (GlassLayer's `live`), and rests again when it stops. */
let liveOn = false
function live(on: boolean) {
  if (on === liveOn) return
  liveOn = on
  for (const i of islands.values()) if (i.kind === 'card') i.el = layerFor(i)
  emit()
}

function layerFor(i: Island): ReactElement {
  const k = KINDS[i.kind] ?? KINDS.btn
  return createElement(GlassLayer, { ...k.props, pulse: i.pulse, disabled: i.held, ...(i.kind === 'card' && liveOn ? { live: true } : null) })
}

function start() {
  if (root) return true
  if (off) return false
  const engine = getGlassEngine()
  if (!engine) return false
  engineAt = engine
  const el = document.createElement('div')
  el.id = 'glass-root'
  el.setAttribute('data-glass-skip', '')
  el.hidden = true
  document.body.appendChild(el)
  root = createRoot(el)
  flushSync(() => root!.render(createElement(Root)))
  document.documentElement.classList.add('lg')
  return true
}

const canvasOf = (host: HTMLElement) => {
  for (let n = host.lastElementChild; n; n = n.previousElementSibling) if (n instanceof HTMLCanvasElement && n.getAttribute('aria-hidden') === 'true') return n
  return null
}

function drop(i: Island) {
  islands.delete(i.host)
  // React takes its canvas out of the host: it must be there (an innerHTML may have taken it).
  if (i.canvas && i.canvas.parentNode !== i.host) i.host.appendChild(i.canvas)
  stats.unmounts++
}

/** The hosts on the page and the glass on them, brought in line. */
function sync() {
  stats.syncs++
  if (!start()) return
  // A lost context makes a new engine: every layer is built again on it.
  const engine = getGlassEngine()
  if (engine && engine !== engineAt) {
    engineAt = engine
    for (const i of islands.values()) {
      i.el = createElement(GlassLayer, { key: ++ids, ...KINDS[i.kind]?.props, pulse: i.pulse, disabled: i.held })
    }
    stats.remounts++
    log({ what: 'context', remount: islands.size })
  }
  let changed = false
  const born: Island[] = []
  for (const i of [...islands.values()]) {
    if (!i.host.isConnected || i.host.getAttribute('data-lg') !== i.kind || (level >= 2 && i.kind !== 'knob')) {
      drop(i)
      changed = true
    } else if (i.canvas && i.canvas.parentNode !== i.host) {
      i.host.appendChild(i.canvas)
      stats.heals++
    }
  }
  if (level < 3)
    for (const host of document.querySelectorAll<HTMLElement>('[data-lg]')) {
      if (islands.has(host)) continue
      const kind = host.getAttribute('data-lg')!
      if (!ENGINE.has(kind)) continue
      if (level >= 2 && kind !== 'knob') continue
      if (level >= 1 && KINDS[kind]?.slow) continue
      if (!host.hasAttribute('data-glass-host')) host.setAttribute('data-glass-host', '')
      const i: Island = { id: ++ids, host, kind, box: host, el: null as unknown as ReactElement, canvas: null, pulse: 0, held: false }
      i.el = layerFor(i)
      islands.set(host, i)
      born.push(i)
      stats.mounts++
      changed = true
    }
  if (changed) {
    flushSync(emit)
    for (const i of born) i.canvas = canvasOf(i.host)
  }
}

let queued = false
const later = () => {
  if (queued) return
  queued = true
  queueMicrotask(() => {
    queued = false
    sync()
    syncBadges()
  })
}

function pulse(host: HTMLElement) {
  const i = islands.get(host)
  if (!i) return
  i.pulse++
  i.el = layerFor(i)
  emit()
}

/** While a host moves under a finger or a transition, its glass rests (the plain CSS look shows): no frame is dropped. */
function hold(host: HTMLElement, on: boolean) {
  const i = islands.get(host)
  if (!i || i.held === on) return
  i.held = on
  i.el = layerFor(i)
  emit()
}

// ---------------------------------------------------------------------------------------------
// Badge: the kit's GlassBadge in a slot `<span data-lg-badge="›››" data-flow="1|-1" data-ok="0|1">`: the exit side, as arrows that
// flow that way. Orange; green while he faces the exit.
const badges = new Map<HTMLElement, { id: number; box: HTMLElement; key: string }>()
function syncBadges() {
  if (!root) return
  let changed = false
  for (const slot of document.querySelectorAll<HTMLElement>('[data-lg-badge]')) {
    const key = `${slot.dataset.lgBadge}|${slot.dataset.flow}|${slot.dataset.ok}`
    let b = badges.get(slot)
    if (!b) {
      const box = document.createElement('span')
      box.className = 'lg-badge'
      b = { id: ++ids, box, key: '' }
      badges.set(slot, b)
    }
    if (b.box.parentNode !== slot) slot.replaceChildren(b.box)
    if (b.key === key) continue
    b.key = key
    extra.set(b.id, {
      box: b.box,
      el: createElement(GlassBadge, {
        key,
        speed: slot.dataset.flow === '1' ? -0.9 : 0.9,
        dotColor: 'transparent',
        className: `${slot.dataset.size === 's' ? 'h-[30px] w-[72px] text-[23px]' : 'h-[34px] w-[104px] text-[27px]'} text-white ${slot.dataset.ok === '1' ? 'bg-emerald-600' : 'bg-orange-600'}`,
        children: slot.dataset.lgBadge!,
      }),
    })
    changed = true
  }
  for (const [slot, b] of badges) {
    if (slot.isConnected) continue
    badges.delete(slot)
    extra.delete(b.id)
    changed = true
  }
  if (changed) flushSync(emit)
}

// ---------------------------------------------------------------------------------------------
// One question, asked from code: the kit's GlassDialog as an alert, through createConfirm().
let ask: ReturnType<typeof createConfirm> | null = null
let askId = 0
function confirmGlass(q: { title: string; body?: string; ok: string; cancel?: string }): Promise<boolean> {
  if (!start()) return Promise.resolve(window.confirm(q.title))
  ask ??= createConfirm()
  askId ||= ++ids
  extra.set(askId, {
    box: document.body,
    el: createElement(
      GlassDialog,
      { alert: true, controller: ask.controller },
      createElement(
        GlassDialogContent,
        null,
        createElement(GlassDialogTitle, null, q.title),
        q.body ? createElement(GlassDialogDescription, null, q.body) : null,
        createElement(GlassDialogFooter, null, createElement(GlassDialogClose, null, q.cancel ?? 'Cancel'), createElement(GlassDialogClose, { variant: 'solid', value: 'confirm' }, q.ok)),
      ),
    ),
  })
  flushSync(emit)
  return ask()
}

// ---------------------------------------------------------------------------------------------
// Slow frames: measured with the page's own frames while something is pressed or dragged. Three
// presses in a row whose frames run under 30 a second take the glass down one step: any step
// below the top means the CSS look everywhere. Kept for a week, then tried again.
const SLOW_MS = 34
let slowRuns = 0
function watchFrames() {
  try {
    const kept = JSON.parse(localStorage.getItem('glassLevel2') || 'null')
    if (kept && Date.now() - kept.at < 7 * 864e5) level = kept.level
  } catch {
    // no storage: start from the top
  }
  let sampling = false
  addEventListener(
    'pointerdown',
    () => {
      if (sampling || !root || document.hidden) return
      sampling = true
      const gaps: number[] = []
      let last = 0
      const t0 = performance.now()
      const tick = (t: number) => {
        if (last) gaps.push(t - last)
        last = t
        if (t - t0 < 1200 && !document.hidden) return void requestAnimationFrame(tick)
        sampling = false
        if (gaps.length < 8) return
        gaps.sort((a, b) => a - b)
        const median = gaps[gaps.length >> 1]
        slowRuns = median > SLOW_MS ? slowRuns + 1 : 0
        if (slowRuns >= 3 && level < 3) {
          slowRuns = 0
          level = 3
          log({ what: 'slow', median: Math.round(median), level })
          try {
            localStorage.setItem('glassLevel2', JSON.stringify({ level, at: Date.now() }))
          } catch {
            // fine
          }
          if (level >= 3) document.documentElement.classList.remove('lg')
          sync()
        }
      }
      requestAnimationFrame(tick)
    },
    { passive: true, capture: true },
  )
}

// ---------------------------------------------------------------------------------------------
function boot() {
  if (!start()) {
    log({ what: 'off', why: off ? 'disabled' : 'no webgl2' })
    return
  }
  // the light that follows a held finger kept every glass awake, measured and redrawn for as long as anything was dragged
  LIGHT.on = false
  watchFrames()
  new MutationObserver((records) => {
    for (const r of records) if (r.type === 'childList' && (r.addedNodes.length || r.removedNodes.length)) return later()
  }).observe(document.body, { childList: true, subtree: true })
  // Hours in the background, or a context the system took back: look again when the page shows.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) sync()
  })
  sync()
  syncBadges()
}

window.GLASS = {
  get ok() {
    return !!root
  },
  sync: () => {
    sync()
    syncBadges()
  },
  pulse,
  hold,
  live,
  light: (host: Element) => lightGlass(host),
  confirm: confirmGlass,
  get level() {
    return level
  },
  state: () => ({ hosts: islands.size, level, ...stats, engine: !!getGlassEngine() }),
  /** Tests: the island on a host (its canvas, to check it is the same one). */
  canvasOf: (host: HTMLElement) => islands.get(host)?.canvas ?? null,
  disable: () => {
    off = true
  },
}

if (new URLSearchParams(location.search).has('noglass')) off = true
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot)
else boot()
