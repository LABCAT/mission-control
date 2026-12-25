import type { BlockMedia, BlockMediaVariant } from './types'

/**
 * Payload returns an upload as either the populated document or its id. Renderers need the
 * document; anything else (an id, null, a missing value) draws nothing.
 */
export const mediaFrom = (value: BlockMedia | number | null | undefined): BlockMedia | null =>
  value && typeof value === 'object' ? value : null

// mission-control: the `<source>` elements for an uploaded image (PJ-85). The CMS stores each
// image as the original plus 320/640/960/1280 px variants in AVIF and WebP (named `w320-avif`,
// `w640-webp`, ...). A browser takes the first `<source>` whose type it supports, so AVIF is
// listed before WebP; the `<img>` inside keeps the original as the fallback. An image with no
// variants (uploaded before they existed, a GIF, or while the free limit was used up) gets none
// and is drawn exactly as before.
const FORMATS = [
  { name: 'avif', type: 'image/avif' },
  { name: 'webp', type: 'image/webp' },
] as const

export type PictureSource = { srcset: string; type: string }

const widthOf = (name: string): number => Number(/^w(\d+)-/.exec(name)?.[1] ?? 0)

export const pictureSources = (
  image: { variants?: null | Record<string, BlockMediaVariant | null | undefined> } | null | undefined,
): PictureSource[] => {
  const variants = image?.variants
  if (!variants) return []

  const sources: PictureSource[] = []
  for (const { name, type } of FORMATS) {
    const seen = new Set<string>()
    const candidates = Object.entries(variants)
      .filter((entry): entry is [string, BlockMediaVariant] => Boolean(entry[1]) && entry[0].endsWith(`-${name}`))
      .map(([key, variant]) => ({ url: variant.url, width: variant.width || widthOf(key) }))
      .filter((candidate): candidate is { url: string; width: number } => Boolean(candidate.url) && candidate.width > 0)
      .sort((a, b) => a.width - b.width)
      // A small image shares one file between sizes: list each (file, width) once.
      .filter(({ url, width }) => !seen.has(`${url} ${width}`) && Boolean(seen.add(`${url} ${width}`)))
    if (candidates.length === 0) continue

    sources.push({ srcset: candidates.map(({ url, width }) => `${url} ${width}w`).join(', '), type })
  }

  return sources
}
