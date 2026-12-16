// 360 view for equirectangular panoramas, as in Immich: a panorama slide shows
// a Photo Sphere Viewer in place of its flat image. A drag turns the view, so
// the previous / next arrows (and the arrow keys) are the way to another photo.
// Two toolbar buttons show on these slides: spin speed and the little-planet
// view (planet.ts).
// Photo Sphere Viewer is vendored with three.js as one bundle (see
// app/scripts/vendor-panorama.mjs) and loaded when the first panorama slide
// opens, so galleries without a panorama never fetch it.

import { state } from './state.js'
import { ICON_PLANET, ICON_SPIN } from './icons.js'
import { createPlanet, Planet } from './planet.js'
import type { Viewer } from '@photo-sphere-viewer/core'
import type { GalleryItem } from '../shared/types.js'

type Padding = Record<'top' | 'bottom' | 'left' | 'right', number>

// Just enough of PhotoSwipe's surface for this file; its types are not bundled
interface PswpSlide {
  index: number
  isActive: boolean
  data: unknown
  // The `.pswp__item` that holds the slide: the size of the lightbox, and moved by a slide change
  holderElement: HTMLElement | null
}

interface PswpInstance {
  currIndex: number
  currSlide?: PswpSlide
  element: HTMLElement
  viewportSize: { x: number, y: number }
  options: { paddingFn?: (viewportSize: { x: number, y: number }, data: unknown, index: number) => Padding }
  on: (event: string, cb: () => void) => void
  ui: { registerElement: (config: Record<string, unknown>) => void }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LightboxInstance = any

/** The viewer on the current slide. Only one exists at a time. */
interface View {
  slide: PswpSlide
  planetShown: boolean
  togglePlanet: () => void
  /** Spin again now, with no wait for the idle time. */
  resumeSpin: () => void
  /** Fit the viewer to the slide area, which a docked sidebar makes narrower. */
  place: () => void
  destroy: () => void
}

// Set on the PhotoSwipe element while a 360 view is up, so CSS can show the arrows
const PANORAMA_CLASS = 'pswp--panorama'
// Degrees per second
const SPIN_LEVELS: Array<[string, number]> = [['Off', 0], ['Slow', 2], ['Medium', 6], ['Fast', 14]]
// The view resumes its spin after this long without input
const IDLE_MS = 4000

// Sticky across slides and reopens of the lightbox
let spinLevel = 1
// Set when the browser turns out to have no WebGL2, which the planet view needs
let planetUnsupported = false
let view: View | null = null
let loading: Promise<typeof Viewer> | null = null
// The toolbar buttons of the open lightbox, re-rendered when the view changes
let buttonRefreshers: Array<() => void> = []

const spinSpeed = () => SPIN_LEVELS[spinLevel][1]
const refreshButtons = () => buttonRefreshers.forEach(refresh => refresh())

/*
  Relative to this file's URL (`/share/static/<version>/js/client/`), so the
  viewer loads from the same versioned path as the rest of the client and a
  release never mixes with a cached copy of an older one.
*/
const vendorUrl = (file: string) => new URL('../../photo-sphere-viewer/' + file, import.meta.url).href

/** Load the viewer bundle and its stylesheet, once. A failed load is tried again on the next panorama slide. */
function loadViewer (): Promise<typeof Viewer> {
  if (!loading) {
    const css = document.createElement('link')
    css.rel = 'stylesheet'
    css.href = vendorUrl('photo-sphere-viewer.css')
    // The viewer checks for its stylesheet when it starts, so wait for it
    const styled = new Promise<void>((resolve, reject) => {
      css.onload = () => resolve()
      css.onerror = () => reject(new Error('The 360 viewer stylesheet failed to load'))
    })
    document.head.appendChild(css)
    loading = Promise.all([import(vendorUrl('photo-sphere-viewer.esm.js')), styled]).then(([module]) => module.Viewer)
    loading.catch(() => {
      css.remove()
      loading = null
    })
  }
  return loading
}

function element<K extends keyof HTMLElementTagNameMap> (tag: K, className: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  el.className = className
  return el
}

/** Take the 360 view down. With a `slide`, only when the view is on that slide. */
function unmount (slide?: PswpSlide): void {
  if (!view || (slide && view.slide !== slide)) return
  view.destroy()
  view = null
  refreshButtons()
}

/** Put a 360 view on `slide` when it is the current slide and its photo is a panorama. */
function mount (pswp: PswpInstance, slide: PswpSlide): void {
  const item: GalleryItem | undefined = state.items[slide.index]
  const holder = slide.holderElement
  if (!item?.panorama || !slide.isActive || !holder || view?.slide === slide) return
  unmount()

  const root = element('div', 'ipp-panorama')
  const sphere = element('div', 'ipp-panorama__view')
  const canvas = element('canvas', 'ipp-panorama__planet')
  root.append(sphere, canvas)
  // PhotoSwipe must not see these, or it swipes and zooms the flat image under the view
  for (const type of ['pointerdown', 'mousedown', 'touchstart', 'wheel']) {
    root.addEventListener(type, e => e.stopPropagation())
  }
  holder.appendChild(root)
  pswp.element.classList.add(PANORAMA_CLASS)

  let viewer: Viewer | null = null
  let planet: Planet | null = null
  let ready = false
  let destroyed = false
  let pointerDown = false
  let lastInput = 0
  let lastFrame = 0
  let frameRequest = 0

  const onInput = () => { lastInput = Date.now() }
  const onPointerDown = () => {
    pointerDown = true
    onInput()
  }
  // On the window: a drag can end outside the view. Every other release on
  // the page lands here too, such as a click on a toolbar button, and that is
  // not input to the view.
  const onPointerUp = () => {
    if (!pointerDown) return
    pointerDown = false
    onInput()
  }
  root.addEventListener('pointerdown', onPointerDown)
  root.addEventListener('wheel', onInput)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerUp)

  const spin = (now: number) => {
    frameRequest = requestAnimationFrame(spin)
    // A background tab pauses the frames; the cap stops a jump on return
    const seconds = Math.min((now - lastFrame) / 1000, 0.1)
    lastFrame = now
    if (!viewer || !ready || current.planetShown || pointerDown || !spinSpeed()) return
    if (Date.now() - lastInput < IDLE_MS) return
    const { yaw, pitch } = viewer.getPosition()
    viewer.rotate({ yaw: yaw + spinSpeed() * Math.PI / 180 * seconds, pitch })
  }

  // The full-size image can be refused (e.g. share download off); the preview always loads
  const sources = item.fullUrl && item.fullUrl !== item.previewUrl ? [item.fullUrl, item.previewUrl] : [item.previewUrl]
  const load = (active: Viewer, index: number): Promise<unknown> => active.setPanorama(sources[index]).catch(err => {
    if (destroyed || index + 1 >= sources.length) throw err
    return load(active, index + 1)
  })

  const current: View = {
    slide,
    planetShown: false,
    togglePlanet () {
      if (!planet) {
        planet = createPlanet(canvas, sources, spinSpeed, IDLE_MS)
        if (!planet) {
          planetUnsupported = true
          return
        }
      }
      current.planetShown = !current.planetShown
      sphere.hidden = current.planetShown
      if (current.planetShown) {
        planet.show()
      } else {
        planet.hide()
        viewer?.autoSize()
        onInput()
      }
    },
    resumeSpin () {
      lastInput = 0
    },
    place () {
      const pad = pswp.options.paddingFn?.(pswp.viewportSize, slide.data, slide.index)
      root.style.inset = pad ? `${pad.top}px ${pad.right}px ${pad.bottom}px ${pad.left}px` : '0'
      viewer?.autoSize()
    },
    destroy () {
      destroyed = true
      cancelAnimationFrame(frameRequest)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      planet?.destroy()
      if (viewer) {
        // The viewer's own destroy() keeps the WebGL context until the garbage
        // collector runs, and a browser allows only about 16 of them
        const gl = sphere.querySelector('canvas')?.getContext('webgl2')
        viewer.destroy()
        gl?.getExtension('WEBGL_lose_context')?.loseContext()
      }
      root.remove()
      pswp.element.classList.remove(PANORAMA_CLASS)
    }
  }
  view = current
  current.place()
  refreshButtons()

  loadViewer().then(ViewerClass => {
    if (destroyed) return
    // The same settings as Immich's viewer
    viewer = new ViewerClass({
      container: sphere,
      navbar: false,
      touchmoveTwoFingers: false,
      mousewheelCtrlKey: false,
      minFov: 15,
      maxFov: 90,
      fisheye: false
    })
    frameRequest = requestAnimationFrame(spin)
    return load(viewer, 0).then(() => { ready = true })
  }).catch(() => {
    // The viewer shows its own message when the image fails. Without the
    // viewer itself, the flat image is the best that is left.
    if (!viewer) unmount(slide)
  })
}

/** Register a round toolbar button that shows only on panorama slides. */
function registerButton (pswp: PswpInstance, name: string, html: string, render: (el: HTMLElement) => void, onClick: () => void): void {
  pswp.ui.registerElement({
    name,
    order: 7, // After the preloader, which pushes it to the right
    isButton: true,
    html,
    onInit: (el: HTMLElement) => {
      const refresh = () => {
        el.hidden = !state.items[pswp.currIndex]?.panorama
        render(el)
      }
      el.addEventListener('click', () => {
        onClick()
        refreshButtons()
      })
      pswp.on('change', refresh)
      buttonRefreshers.push(refresh)
      refresh()
    }
  })
}

function describe (el: HTMLElement, label: string): void {
  el.setAttribute('aria-label', label)
  el.setAttribute('title', label)
}

/**
 * Show a 360 view on every panorama slide, with its two toolbar buttons. A
 * lazy album item is known as a panorama only once its detail arrives, so the
 * view can also come up a moment after the slide does.
 */
export function registerPanorama (lightbox: LightboxInstance): void {
  lightbox.on('slideActivate', ({ slide }: { slide: PswpSlide }) => mount(lightbox.pswp, slide))
  lightbox.on('slideDeactivate', ({ slide }: { slide: PswpSlide }) => unmount(slide))
  lightbox.on('slideDestroy', ({ slide }: { slide: PswpSlide }) => unmount(slide))
  lightbox.on('close', () => unmount())
  lightbox.on('destroy', () => unmount())
  lightbox.on('resize', () => view?.place())

  lightbox.on('uiRegister', () => {
    const pswp: PswpInstance = lightbox.pswp
    buttonRefreshers = []

    // The speed is the one state an icon can't show, so this button keeps a word
    registerButton(pswp, 'spin-button', ICON_SPIN + '<span class="ipp-spin__speed"></span>', el => {
      const [label, speed] = SPIN_LEVELS[spinLevel]
      const word = el.querySelector('.ipp-spin__speed')
      if (word) word.textContent = label
      el.classList.toggle('ipp-spin--off', !speed)
      describe(el, 'Spin speed: ' + label)
    }, () => {
      spinLevel = (spinLevel + 1) % SPIN_LEVELS.length
      // A new speed must show at once, also just after a drag
      view?.resumeSpin()
    })

    registerButton(pswp, 'planet-button', ICON_PLANET, el => {
      const shown = !!view?.planetShown
      if (planetUnsupported) el.hidden = true
      el.classList.toggle('ipp-planet--on', shown)
      el.setAttribute('aria-pressed', String(shown))
      describe(el, shown ? 'Back to the 360 view' : 'Little planet view')
    }, () => view?.togglePlanet())

    // A lazy album item's detail can arrive after its slide became the current one
    state.slideRefreshers.push(() => {
      if (pswp.currSlide) mount(pswp, pswp.currSlide)
      refreshButtons()
    })
  })
}
