import { experimental_AstroContainer as AstroContainer } from 'astro/container'
import { EMPTY_JOB_FORM } from '@mission-control/launchpad/account'
import { beforeAll, describe, expect, it } from 'vitest'

import { lexicalToHtml } from '@mission-control/rocketship-payload/richtext'

import type { JobFormOptions } from '../job-form-handlers'
// Same repository, different package: the description markup is the CMS's, rendered by the site.
import { textToDescription } from '../../../../packages/payload-jobs/src/job-description'
import JobFormView from './JobFormView.astro'

let container: Awaited<ReturnType<typeof AstroContainer.create>>
beforeAll(async () => {
  container = await AstroContainer.create()
})

const OPTIONS: JobFormOptions = {
  categories: [{ id: 1, name: 'Tourism' }, { id: 2, name: 'Retail' }],
  locations: [
    { id: 20, name: 'Port Vila', parent: 10 },
    { id: 10, name: 'Efate', parent: null },
    { id: 30, name: 'Remote / anywhere', parent: null },
    { id: 21, name: 'Luganville', parent: 11 },
    { id: 11, name: 'Espiritu Santo', parent: null },
  ],
  plans: [],
  salaryBands: [{ id: 6, name: 'Voluntary', voluntary: true }, { id: 7, name: 'VT 50,000+', voluntary: false }],
  settings: { categoryEditable: true, requireCategory: true },
  types: [{ id: 3, isVolunteer: false, name: 'Full time' }, { id: 4, isVolunteer: true, name: 'Voluntary' }],
}

const draw = (form = EMPTY_JOB_FORM, options = OPTIONS, step: 'details' | 'full' = 'full', problems: { field: string; message: string }[] = []) =>
  container.renderToString(JobFormView, { props: { action: '/account/jobs/new', error: null, form, options, problems, step } })

const chipLabels = (html: string) => [...html.matchAll(/location-chips__chip[^>]*>.*?<span[^>]*>([^<]*)<\/span>/g)].map((match) => match[1])

describe('job form description @S-027', () => {
  it('shows the formatting help and a toolbar that only appears with JavaScript', async () => {
    const html = await draw()

    expect(html).toMatch(/<div[^>]*data-md-toolbar[^>]*hidden/)
    for (const action of ['bold', 'italic', 'heading', 'bullets', 'numbers', 'link']) expect(html).toContain(`data-md="${action}"`)
    expect(html).toContain('<textarea')
    expect(html).toContain('name="description"')
    expect(html).toContain('## Heading')
  })

  it('shows the saved markup, and warns only when the saved description holds more than it can show', async () => {
    const plain = await draw({ ...EMPTY_JOB_FORM, description: '## Role\n\n- one', descriptionPlain: true, id: 5 })
    expect(plain).toContain('## Role')
    expect(plain).not.toContain('cannot show')

    const rich = await draw({ ...EMPTY_JOB_FORM, descriptionPlain: false, id: 5 })
    expect(rich).toContain('cannot show')
  })

  it('renders what an employer typed as safe HTML on the job page', () => {
    const html = lexicalToHtml(
      textToDescription('## Role\n\n- Roast **fresh** beans\n\nSee [us](https://example.com) or [bad](javascript:alert(1)) <script>alert(1)</script>'),
    )

    expect(html).toContain('<h2>Role</h2>')
    expect(html).toMatch(/<ul[^>]*>.*<li[^>]*>.*<strong>fresh<\/strong>.*<\/li>.*<\/ul>/s)
    expect(html).toMatch(/<a [^>]*href="https:\/\/example.com"/)
    expect(html).not.toMatch(/href="javascript/i)
    expect(html).not.toContain('<script>')
  })
})

describe('job form category rules @S-028', () => {
  it('marks the category required when the site requires one, and not when it does not', async () => {
    const required = await draw()
    expect(required).toMatch(/<select[^>]*id="job-categories"[^>]*required/)

    const optional = await draw(EMPTY_JOB_FORM, { ...OPTIONS, settings: { categoryEditable: true, requireCategory: false } })
    expect(optional).not.toMatch(/<select[^>]*id="job-categories"[^>]*required/)
  })

  it('shows the categories of a live job read-only when the site froze them, and still posts none', async () => {
    const html = await draw({ ...EMPTY_JOB_FORM, categories: [2], categoriesLocked: true, id: 8, status: 'published' })

    expect(html).not.toContain('name="categories"')
    expect(html).toContain('Retail')
    expect(html).toContain('cannot be changed')
  })

  it('names the category problem the CMS reported', async () => {
    const html = await draw(EMPTY_JOB_FORM, OPTIONS, 'full', [{ field: 'categories', message: 'Choose at least one category.' }])

    expect(html).toContain('Choose at least one category.')
    expect(html).toMatch(/<select[^>]*aria-invalid="true"[^>]*id="job-categories"/)
  })
})

describe('job form type and salary band @S-029', () => {
  it('requires a job type, and flags volunteer types and the Voluntary band for the preselect', async () => {
    const html = await draw()

    expect(html).toMatch(/<select[^>]*id="job-type"[^>]*required/)
    expect(html).toMatch(/<option data-volunteer[^>]*value="4"[^>]*>Voluntary<\/option>/)
    expect(html).not.toMatch(/<option data-volunteer[^>]*value="3"/)
    expect(html).toMatch(/<option data-voluntary[^>]*value="6"[^>]*>Voluntary<\/option>/)
    expect(html).toContain('name="salaryBand"')
    expect(html).toContain('name="displayedSalary"')
  })

  it('keeps the chosen band and type when the form comes back', async () => {
    const html = await draw({ ...EMPTY_JOB_FORM, jobType: 3, salaryBand: 7 })

    expect(html).toMatch(/<option[^>]*value="7"[^>]*selected/)
    expect(html).toMatch(/<option[^>]*value="3"[^>]*selected/)
  })
})

describe('job form location chips @S-030', () => {
  it('draws a checkbox chip for every place, towns after their island, with the path as the label', async () => {
    const html = await draw()
    const labels = chipLabels(html)

    expect(labels).toEqual(['Efate', 'Efate › Port Vila', 'Remote / anywhere', 'Espiritu Santo', 'Espiritu Santo › Luganville'])
    expect(html.match(/name="location"/g)).toHaveLength(5)
    expect(html).toContain('name="locationDetails"')
  })

  it('keeps the chips in a real list, because role="group" on the <ul> orphans its <li> items @S-009 @S-030', async () => {
    const html = await draw()

    expect(html).toMatch(/<ul[^>]*class="location-chips__list[^"]*"[^>]*aria-label="Locations"/)
    expect(html).not.toMatch(/<ul[^>]*location-chips__list[^>]*role=/)
  })

  it('checks the places the job already has, and hides the type-ahead until JavaScript runs', async () => {
    const html = await draw({ ...EMPTY_JOB_FORM, location: [20, 30] })

    expect(html).toMatch(/<input[^>]*checked[^>]*value="20"|<input[^>]*value="20"[^>]*checked/)
    expect(html).toMatch(/<input[^>]*checked[^>]*value="30"|<input[^>]*value="30"[^>]*checked/)
    expect(html).not.toMatch(/<input[^>]*checked[^>]*value="10"|<input[^>]*value="10"[^>]*checked/)
    expect(html).toMatch(/<input[^>]*data-chip-filter[^>]*hidden|<input[^>]*hidden[^>]*data-chip-filter/)
    expect(html).not.toMatch(/<input[^>]*data-chip-filter[^>]*name=/)
  })

  it('still lists a place whose parent is missing or loops, rather than dropping it', async () => {
    const html = await draw(EMPTY_JOB_FORM, { ...OPTIONS, locations: [{ id: 1, name: 'Orphan', parent: 99 }, { id: 2, name: 'A', parent: 3 }, { id: 3, name: 'B', parent: 2 }] })

    const labels = chipLabels(html)

    expect(labels).toEqual(['Orphan', 'A', 'A › B'])
  })
})
