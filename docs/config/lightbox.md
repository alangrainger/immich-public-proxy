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

Offer a 360 viewer for equirectangular panoramas, as detected by Immich. A 360 button appears in the lightbox toolbar on those photos. The viewer loads the full-size image when [`maxZoomQuality`](/config/ipp-options#maxzoomquality) is `fullsize` and the share allows downloads, and the preview otherwise. Visitors can switch it to a little-planet view.

When a share's **"Show metadata"** toggle in Immich is off, Immich still reports which photos are panoramas for an album share, but not for a share of selected photos. Panoramas in such a share show as flat images with no 360 button.

## `panoramaAutoOpen`

**Type:** `bool` · **Default:** `false`

Open the 360 viewer straight away when a panorama slide is shown, instead of waiting for the 360 button. The viewer covers the photo, so a visitor then moves to the next photo with the viewer's own buttons or the arrow keys, not with a swipe. Only takes effect when [`panorama`](#panorama) is on.

A share of a single panorama opens the viewer straight away whatever this setting says, as there is no next photo to swipe to.

## `options`

**Type:** `object`

Custom [PhotoSwipe options](https://photoswipe.com/options/) to override defaults (e.g. `{"wheelToZoom": true}`).
