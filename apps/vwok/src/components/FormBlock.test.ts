import { experimental_AstroContainer as AstroContainer } from 'astro/container'
import { beforeAll, describe, expect, it, vi } from 'vitest'

let siteKey: string | undefined

vi.mock('../env', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../env')>()),
  siteEnv: async () => ({ PUBLIC_TURNSTILE_SITE_KEY: siteKey }),
}))

import FormBlock from './FormBlock.astro'

const block = {
  blockType: 'form',
  form: {
    id: 7,
    fields: [
      { blockType: 'text', label: 'Your Name', name: 'your-name', required: true, width: 100 },
      { blockType: 'email', label: 'Your email', name: 'your-email', required: true, width: 100 },
      { blockType: 'textarea', label: 'Message', name: 'message', required: true, width: 100 },
    ],
    title: 'Contact',
  },
  heading: 'Contact us',
}

let container: Awaited<ReturnType<typeof AstroContainer.create>>
beforeAll(async () => {
  container = await AstroContainer.create()
})

const render = (search = '', path = '/contact') =>
  container.renderToString(FormBlock, {
    props: { block },
    request: new Request(`https://vanuatuwok.vu${path}${search}`),
  })

describe('the contact form on the page @S-005 @S-135', () => {
  it('posts to the site, with the form, the honeypot and the page to return to', async () => {
    siteKey = undefined
    const html = await render()

    expect(html).toMatch(/<form[^>]+action="\/forms\/submit"[^>]*method="POST"/i)
    expect(html).toContain('name="form"')
    expect(html).toContain('name="rp-website"')
    expect(html).toMatch(/name="_return"[^>]*value="\/contact"/)
    expect(html).toContain('name="your-email"')
    expect(html).toContain('name="message"')
  })

  it('draws no Turnstile widget, and ships no script, when the deployment has no site key', async () => {
    siteKey = undefined
    const html = await render()

    expect(html).not.toContain('data-turnstile-options')
    expect(html).not.toContain('<script')
  })

  it('draws the Turnstile widget with the token field when a site key is set', async () => {
    siteKey = '1x00000000000000000000AA'
    const html = await render()

    expect(html).toContain('data-turnstile-options')
    expect(html).toContain('name="cf-turnstile-response"')
    expect(html).toContain('1x00000000000000000000AA')
  })

  it('confirms a sent message and explains a failure, in fixed wording', async () => {
    siteKey = undefined
    expect(await render('?form=sent')).toContain('Thank you. Your message has been sent.')

    const failed = await render('?form=error&reason=rate-limited')
    expect(failed).toContain('wait a minute')

    const forged = await render('?form=error&reason=%3Cb%3Ehi%3C/b%3E')
    expect(forged).not.toContain('<b>hi</b>')
  })
})
