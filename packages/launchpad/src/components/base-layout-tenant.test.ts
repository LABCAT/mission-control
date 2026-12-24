import { experimental_AstroContainer as AstroContainer } from 'astro/container'
import { beforeAll, describe, expect, it } from 'vitest'

import BaseLayout from './BaseLayout.astro'
import type { SiteTenant } from '../tenant/types'

let container: Awaited<ReturnType<typeof AstroContainer.create>>

beforeAll(async () => {
  container = await AstroContainer.create()
})

const wok: SiteTenant = {
  branding: {
    colorAccent: '#dd3333',
    colorHover: '#b02a2a',
    colorPrimary: '#d0d0d0',
    logo: { alt: 'Vanuatu Wok', height: 60, url: 'https://cdn.example/wok-logo.png', width: 200 },
  },
  defaultLocale: 'en',
  name: 'Vanuatu Wok',
  slug: 'vwok',
}

const other: SiteTenant = {
  branding: {
    colorAccent: '#1155cc',
    colorHover: '#0b3d91',
    colorPrimary: '#eeeeee',
    logo: { alt: 'Other Jobs', height: 40, url: 'https://cdn.example/other-logo.png', width: 120 },
  },
  defaultLocale: 'fr',
  locales: [{ locale: 'fr' }],
  name: 'Other Jobs',
  slug: 'other',
}

const draw = (tenant: SiteTenant, props: Record<string, unknown> = {}) =>
  container.renderToString(BaseLayout, {
    props: { description: `Jobs at ${tenant.name}.`, path: '/jobs', siteUrl: `https://${tenant.slug}.test`, tenant, title: `Jobs | ${tenant.name}`, ...props },
    slots: { default: '<p>body</p>' },
  })

describe('the public layout per tenant', () => {
  it('declares the tenant language on the html element and shows no locale switcher @S-008', async () => {
    const html = await draw(wok)

    expect(html).toContain('<html lang="en"')
    // The default is English when the tenant sets nothing.
    expect(await draw({ name: 'Bare' })).toContain('<html lang="en"')
    // The attribute follows the setting, it is not hard-coded.
    expect(await draw(other)).toContain('<html lang="fr"')
    // English only: no alternate-language links, no language picker or switcher in the markup.
    expect(html).not.toContain('hreflang')
    expect(html).not.toMatch(/locale-switch|language-switch|lang-switch|<select[^>]*name="(lang|locale)"/i)
  })

  it('uses only the tenant’s own logo and theme tokens, and never another tenant’s @S-010', async () => {
    const wokHtml = await draw(wok)
    const otherHtml = await draw(other)

    expect(wokHtml).toContain('https://cdn.example/wok-logo.png')
    expect(wokHtml).toContain('--rs-color-accent: #d0d0d0')
    expect(wokHtml).not.toContain('other-logo.png')
    expect(wokHtml).not.toContain('#1155cc')
    expect(wokHtml).not.toContain('Other Jobs')

    expect(otherHtml).toContain('https://cdn.example/other-logo.png')
    expect(otherHtml).toContain('--rs-color-accent: #eeeeee')
    expect(otherHtml).not.toContain('wok-logo.png')
    expect(otherHtml).not.toContain('#dd3333')
    expect(otherHtml).not.toContain('Vanuatu Wok')
  })

  it('writes one canonical, a title, a description and the OG and Twitter tags from the tenant @S-125', async () => {
    for (const tenant of [wok, other]) {
      const html = await draw(tenant, { image: `https://${tenant.slug}.test/og/jobs.png` })
      const origin = `https://${tenant.slug}.test`

      expect(html.match(/<link rel="canonical"/g)).toHaveLength(1)
      expect(html).toContain(`<link rel="canonical" href="${origin}/jobs/">`)
      expect(html).toContain(`<title>Jobs | ${tenant.name}</title>`)
      expect(html).toContain(`<meta name="description" content="Jobs at ${tenant.name}.">`)
      expect(html).toContain(`<meta property="og:site_name" content="${tenant.name}">`)
      expect(html).toContain(`<meta property="og:title" content="Jobs | ${tenant.name}">`)
      expect(html).toContain(`<meta property="og:url" content="${origin}/jobs/">`)
      expect(html).toContain(`<meta property="og:description" content="Jobs at ${tenant.name}.">`)
      expect(html).toContain(`<meta property="og:image" content="${origin}/og/jobs.png">`)
      expect(html).toContain('<meta name="twitter:card" content="summary_large_image">')
      expect(html).toContain(`<meta name="twitter:image" content="${origin}/og/jobs.png">`)
    }
  })
})
