/** Where an old config key went. */
export interface RenamedKey {
  /** The current dotted path. */
  to: string
  /** How the values changed, when moving the value across is not enough. */
  note?: string
}

/** The page that `docs/config/upgrading.md` is published at. */
export const RENAMED_KEYS_URL = 'https://docs.ipp.nz/config/upgrading'

/**
 * Config keys that IPP 4.0 stopped reading, by their old dotted path. The same
 * rows as the tables in `docs/config/upgrading.md`; a test keeps the two in step.
 */
export const RENAMED_KEYS: Record<string, RenamedKey> = {
  'ipp.singleImageGallery': { to: 'ipp.gallery.singleImage' },
  'ipp.singleItemAutoOpen': { to: 'ipp.gallery.singleItemAutoOpen' },
  'ipp.showGalleryTitle': { to: 'ipp.gallery.showTitle' },
  'ipp.showGalleryDescription': { to: 'ipp.gallery.showDescription' },
  'ipp.groupGalleryByDate': { to: 'ipp.gallery.groupByDate' },
  'lightGallery.controls': { to: 'ipp.lightbox.showArrows' },
  'lightGallery.download': { to: 'ipp.lightbox.showDownload' },
  'lightGallery.mobileSettings.controls': { to: 'ipp.lightbox.mobileArrows' },
  'ipp.allowDownloadAll': { to: 'ipp.allowDownload' },
  'ipp.downloadOriginalPhoto': { to: 'ipp.maxDownloadQuality', note: 'true is "original" and false is "preview"' }
}
