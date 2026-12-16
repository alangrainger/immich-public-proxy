// 360 viewer for equirectangular panoramas: a toolbar button on panorama slides
// (and, with ipp.lightbox.panoramaAutoOpen or on a share of one photo, an
// automatic open) that covers the lightbox with a Pannellum view. The view adds
// a spin-speed button, a little-planet mode (planet.ts), previous / next,
// download and a clean view.
// Pannellum is vendored and loaded on first use, so galleries without a
// panorama never fetch it.

import { state } from './state.js'
import {
  ICON_CHEVRON_LEFT,
  ICON_CHEVRON_RIGHT,
  ICON_CLOSE,
  ICON_DOWNLOAD,
  ICON_EYE,
  ICON_EYE_OFF,
  ICON_GLOBE,
  ICON_PLANET,
  ICON_SPIN
} from './icons.js'
import { createPlanet, Planet } from './planet.js'
import type { GalleryItem } from '../shared/types.js'

interface PannellumViewer {
  destroy: () => void
  stopOrientation: () => void
  resize: () => void
  startAutoRotate: (speed: number, pitch?: number) => void
  stopAutoRotate: () => void
  getPitch: () => number
  getConfig: () => { autoRotate?: number | false }
  on: (event: string, cb: () => void) => void
}

interface PswpInstance {
  currIndex: number
  element: HTMLElement
  next: () => void
  prev: () => void
  on: (event: string, cb: () => void) => void
  ui: { registerElement: (config: Record<string, unknown>) => void }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LightboxInstance = any

const pannellumGlobal = () => (window as unknown as {
  pannellum: { viewer: (el: HTMLElement, config: Record<string, unknown>) => PannellumViewer }
}).pannellum

// Degrees per second, negative turns left like Pannellum's own auto-rotate
const SPIN_LEVELS: Array<[string, number]> = [['Off', 0], ['Slow', -2], ['Medium', -6], ['Fast', -14]]
// Pannellum stops spinning on touch; the view resumes after this long without input
const IDLE_MS = 4000

let spinLevel = 1
let loading: Promise<void> | null = null
let openView: { close: (dismiss: boolean) => void } | null = null
// The panorama the visitor closed the viewer on, so auto-open leaves it alone
let dismissed: GalleryItem | undefined

/*
  Relative to this file's URL (`/share/static/<version>/js/client/`), so
  Pannellum loads from the same versioned path as the rest of the client and
  a release never mixes with a cached copy of an older one.
*/
const pannellumUrl = (file: string) => new URL('../../pannellum/' + file, import.meta.url).href

function loadPannellum (): Promise<void> {
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const css = document.createElement('link')
      css.rel = 'stylesheet'
      css.href = pannellumUrl('pannellum.css')
      document.head.appendChild(css)
      const script = document.createElement('script')
      script.src = pannellumUrl('pannellum.js')
      script.onload = () => resolve()
      script.onerror = () => {
        loading = null
        reject(new Error('Pannellum failed to load'))
      }
      document.head.appendChild(script)
    })
  }
  return loading
}

function element<K extends keyof HTMLElementTagNameMap> (tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  el.className = className
  if (text) el.textContent = text
  return el
}

/** Give a toolbar control its tooltip and its accessible name. An icon alone has neither. */
function describe (control: HTMLElement, label: string): void {
  control.title = label
  control.setAttribute('aria-label', label)
}

/**
 * An icon control for the viewer's toolbar. `icon` is one of the fixed SVG
 * strings in icons.ts, never text from a share.
 */
function toolControl<K extends 'button' | 'a'> (tag: K, icon: string, label: string): HTMLElementTagNameMap[K] {
  const control = element(tag, 'ipp-panorama__btn')
  if (control instanceof HTMLButtonElement) control.type = 'button'
  control.innerHTML = icon
  describe(control, label)
  return control
}

// stopOrientation first: destroy() leaves the gyroscope's window listener behind
function destroyViewer (viewer: PannellumViewer | null): void {
  viewer?.stopOrientation()
  viewer?.destroy()
}

function open (pswp: PswpInstance, item: GalleryItem): void {
  if (openView) return

  const previousFocus = document.activeElement
  const root = element('div', 'ipp-panorama')
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-label', '360 view')
  const view = element('div', 'ipp-panorama__view')
  const canvas = element('canvas', 'ipp-panorama__planet')
  const tools = element('div', 'ipp-panorama__tools')
  const prev = toolControl('button', ICON_CHEVRON_LEFT, 'Previous photo')
  const next = toolControl('button', ICON_CHEVRON_RIGHT, 'Next photo')
  const spin = toolControl('button', ICON_SPIN, 'Spin speed')
  // The speed is the one state an icon can't show, so this button keeps a word
  const spinSpeed = element('span', 'ipp-panorama__speed')
  spin.append(spinSpeed)
  const planetButton = toolControl('button', ICON_PLANET, 'Little planet view')
  const hide = toolControl('button', ICON_EYE_OFF, 'Hide the controls')
  const close = toolControl('button', ICON_CLOSE, 'Close the 360 view')
  hide.classList.add('ipp-panorama__keep')
  prev.hidden = pswp.currIndex <= 0
  next.hidden = pswp.currIndex >= state.items.length - 1
  tools.append(prev, next, spin)
  tools.append(planetButton)
  if (state.lightboxConfig.showDownload && item.downloadUrl) {
    const download = toolControl('a', ICON_DOWNLOAD, 'Download')
    download.href = item.downloadUrl
    download.download = item.downloadFilename
    tools.append(download)
  }
  tools.append(hide, close)
  root.append(view, canvas, tools)
  // Inside PhotoSwipe's dialog, so its focus trap lets the controls take focus and the lightbox's fullscreen includes it
  pswp.element.appendChild(root)
  const focusClose = () => { if (root.isConnected) close.focus() }
  focusClose()
  // PhotoSwipe puts focus back on its own element when its opening animation ends
  pswp.on('openingAnimationEnd', focusClose)

  const speed = () => SPIN_LEVELS[spinLevel][1]
  const labelSpin = () => {
    spinSpeed.textContent = SPIN_LEVELS[spinLevel][0]
    describe(spin, 'Spin speed: ' + SPIN_LEVELS[spinLevel][0])
  }
  labelSpin()

  let pano: PannellumViewer | null = null
  let planet: Planet | null = null
  let planetShown = false
  let pointerDown = false
  let lastInput = Date.now()
  let timer = 0
  let closed = false

  const url = item.fullUrl || item.previewUrl
  const start = (panorama: string) => {
    const config: Record<string, unknown> = {
      type: 'equirectangular',
      panorama,
      autoLoad: true,
      hfov: 100,
      minHfov: 30,
      maxHfov: 120,
      orientationOnByDefault: false,
      showFullscreenCtrl: false
    }
    if (panorama !== item.previewUrl) config.preview = item.previewUrl
    if (speed()) config.autoRotate = speed()
    pano = pannellumGlobal().viewer(view, config)
    // The full-size image can be refused (e.g. share download off); the preview always loads
    pano.on('error', () => {
      if (closed || panorama === item.previewUrl) return
      destroyViewer(pano)
      start(item.previewUrl)
    })
  }

  const finish = (dismiss: boolean) => {
    if (openView?.close !== finish) return
    closed = true
    window.clearInterval(timer)
    window.removeEventListener('keydown', onKey, true)
    planet?.destroy()
    destroyViewer(pano)
    root.remove()
    openView = null
    if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus()
    if (dismiss) dismissed = item
  }
  const step = (go: () => void) => {
    finish(true)
    go()
  }
  // Capture phase, so PhotoSwipe's own Escape and arrow handling does not also fire
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Tab') {
      const controls = [...root.querySelectorAll<HTMLElement>('button, a[href]')].filter(el => el.offsetParent)
      const edge = e.shiftKey ? controls[0] : controls[controls.length - 1]
      if (controls.length && document.activeElement === edge) {
        e.preventDefault()
        controls[e.shiftKey ? controls.length - 1 : 0].focus()
      }
      return
    }
    if (e.key !== 'Escape' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (e.key === 'Escape') finish(true)
    else if (e.key === 'ArrowLeft' && !prev.hidden) step(() => pswp.prev())
    else if (e.key === 'ArrowRight' && !next.hidden) step(() => pswp.next())
  }

  openView = { close: finish }
  window.addEventListener('keydown', onKey, true)
  pswp.on('close', () => finish(false))

  for (const type of ['pointerdown', 'pointerup', 'wheel', 'touchstart', 'touchend']) {
    root.addEventListener(type, () => { lastInput = Date.now() })
  }
  root.addEventListener('pointerdown', () => { pointerDown = true })
  root.addEventListener('pointerup', () => { pointerDown = false })
  root.addEventListener('pointercancel', () => { pointerDown = false })

  prev.onclick = () => step(() => pswp.prev())
  next.onclick = () => step(() => pswp.next())
  close.onclick = () => finish(true)
  hide.onclick = () => {
    const clean = root.classList.toggle('ipp-panorama--clean')
    hide.innerHTML = clean ? ICON_EYE : ICON_EYE_OFF
    describe(hide, clean ? 'Show the controls' : 'Hide the controls')
  }
  spin.onclick = () => {
    spinLevel = (spinLevel + 1) % SPIN_LEVELS.length
    labelSpin()
    if (planetShown || !pano) return
    if (speed()) pano.startAutoRotate(speed(), pano.getPitch())
    else pano.stopAutoRotate()
  }
  planetButton.onclick = () => {
    if (!planetShown && !planet) {
      planet = createPlanet(canvas, url === item.previewUrl ? [url] : [url, item.previewUrl], speed, IDLE_MS)
      if (!planet) {
        planetButton.hidden = true
        return
      }
    }
    planetShown = !planetShown
    planetButton.classList.toggle('ipp-panorama__btn--on', planetShown)
    view.style.display = planetShown ? 'none' : ''
    if (planetShown) {
      pano?.stopAutoRotate()
      planet?.show()
    } else {
      planet?.hide()
      pano?.resize()
      lastInput = Date.now()
    }
  }

  timer = window.setInterval(() => {
    if (!pano || !speed() || planetShown || pointerDown || pano.getConfig().autoRotate) return
    if (Date.now() - lastInput > IDLE_MS) pano.startAutoRotate(speed(), pano.getPitch())
  }, 1000)

  loadPannellum().then(() => {
    if (openView && root.isConnected) start(url)
  }).catch(() => finish(true))
}

/**
 * Register the 360 toolbar button. It hides itself on slides that are not
 * panoramas. With `ipp.lightbox.panoramaAutoOpen`, or on a share of one
 * photo, the viewer also opens by itself when a panorama slide is shown, including after a lazy album item's
 * detail arrives. Closing the viewer keeps it closed for that slide until the
 * visitor moves on and comes back.
 */
export function registerPanorama (lightbox: LightboxInstance): void {
  lightbox.on('beforeOpen', () => { dismissed = undefined })
  lightbox.on('uiRegister', () => {
    lightbox.pswp.ui.registerElement({
      name: 'panorama-button',
      order: 7, // After the preloader, which pushes it to the right
      isButton: true,
      html: ICON_GLOBE + '<span class="ipp-panorama__label">360</span>',
      onInit: (el: HTMLElement, pswp: PswpInstance) => {
        const update = () => {
          const item = state.items[pswp.currIndex]
          el.hidden = !item?.panorama
          el.setAttribute('aria-label', '360 view')
          el.setAttribute('title', '360 view')
          // A share of one photo has no next slide for a swipe to reach, so
          // the viewer opens there whatever `panoramaAutoOpen` says
          const autoOpen = state.lightboxConfig.panoramaAutoOpen || state.items.length === 1
          if (item?.panorama && item !== dismissed && autoOpen) open(pswp, item)
        }
        el.addEventListener('click', () => {
          const item = state.items[pswp.currIndex]
          if (item?.panorama) open(pswp, item)
        })
        pswp.on('change', () => {
          if (state.items[pswp.currIndex] !== dismissed) dismissed = undefined
          update()
        })
        state.slideRefreshers.push(update)
        update()
      }
    })
  })
}
