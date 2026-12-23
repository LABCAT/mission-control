import { experimental_AstroContainer as AstroContainer } from 'astro/container'
import { beforeAll, describe, expect, it } from 'vitest'

import JobSearchBlock from './JobSearchBlock.astro'

let container: Awaited<ReturnType<typeof AstroContainer.create>>
beforeAll(async () => {
  container = await AstroContainer.create()
})

describe('JobSearchBlock @S-001 @S-013', () => {
  it('is a GET form to the job listing with a keyword box, and no script', async () => {
    const html = await container.renderToString(JobSearchBlock, { props: { block: {} } })

    expect(html).toMatch(/<form[^>]+action="\/jobs"[^>]*method="get"/)
    expect(html).toContain('name="q"')
    expect(html).toContain('type="submit"')
    expect(html).not.toContain('<script')
  })

  it('uses the editor copy and ignores blank fields', async () => {
    const custom = await container.renderToString(JobSearchBlock, {
      props: { block: { heading: 'Find work', placeholder: 'Chef?', submitLabel: 'Go' } },
    })
    expect(custom).toContain('Find work')
    expect(custom).toContain('placeholder="Chef?"')
    expect(custom).toContain('>Go<')

    const blank = await container.renderToString(JobSearchBlock, {
      props: { block: { heading: '  ', placeholder: '', submitLabel: null } },
    })
    expect(blank).not.toContain('<h2')
    expect(blank).toContain('>Search<')
  })
})
