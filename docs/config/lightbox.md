---
prefix: ipp.lightbox
---

# Lightbox

The gallery's lightbox is powered by [PhotoSwipe](https://photoswipe.com/). Configured under `ipp.lightbox`.

## Example

Hide the download button inside the lightbox even though zip downloads are otherwise allowed:

```json
{
  "ipp": {
    "lightbox": {
      "showDownload": false
    }
  }
}
```

## `showArrows`

**Type:** `bool` · **Default:** `true`

Show the prev/next arrows on desktop. They appear when the user hovers the lightbox.

## `mobileArrows`

**Type:** `bool` · **Default:** `false`

Show prev/next arrows on mobile (screens under 640px wide). Off by default, as visitors swipe instead.

## `showDownload`

**Type:** `bool` · **Default:** `true`

Show a download button in the lightbox toolbar. Only takes effect when downloads are also allowed by [`allowDownload`](/config/ipp-options#allowdownload).

## `autoPlayVideos`

**Type:** `bool` · **Default:** `false`

Automatically play videos when their slide opens or becomes active. If the browser blocks unmuted autoplay (e.g. when deep-linking straight to a video), playback falls back to muted.

## `panorama`

**Type:** `bool` · **Default:** `true`

Show equirectangular panoramas, as detected by Immich, in a 360 viewer. The lightbox slide of such a photo shows the 360 view in place of the flat image, as Immich's own viewer does. Two toolbar buttons on these slides set the spin speed and switch to a little-planet view.

Dragging a 360 view turns it, so visitors move to the next photo with the arrows or the arrow keys, not with a swipe. The arrows show on these slides whatever [`showArrows`](#showarrows) and [`mobileArrows`](#mobilearrows) say.

The viewer loads the full-size image when [`maxZoomQuality`](/config/ipp-options#maxzoomquality) is `fullsize` and the share allows downloads, and the preview otherwise.

The viewer is [Photo Sphere Viewer](https://photo-sphere-viewer.js.org/), the library that Immich uses. IPP serves it from its own files, and a browser fetches it only when a panorama opens.

When a share's **"Show metadata"** toggle in Immich is off, Immich still reports which photos are panoramas for an album share, but not for a share of selected photos. Panoramas in such a share show as flat images.

## `options`

**Type:** `object`

Custom [PhotoSwipe options](https://photoswipe.com/options/) to override defaults (e.g. `{"wheelToZoom": true}`).
