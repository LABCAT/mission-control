import type { ImageSize } from 'payload'

// mission-control: responsive image variants for a PageSpeed score of 100. Four widths, each
// as AVIF (smallest, newest) and WebP (wide support), so a site can serve `<picture>` with
// `srcset`. The original stays as the fallback. Never enlarge a small upload.
export const MEDIA_WIDTHS = [320, 640, 960, 1280] as const
export const MEDIA_FORMATS = ['avif', 'webp'] as const

export const mediaVariants: ImageSize[] = MEDIA_WIDTHS.flatMap((width) =>
  MEDIA_FORMATS.map(
    (format): ImageSize => ({
      name: `w${width}-${format}`,
      width,
      fit: 'inside',
      formatOptions: { format, options: format === 'avif' ? { quality: 60 } : { quality: 78 } },
      withoutEnlargement: true,
    }),
  ),
)

