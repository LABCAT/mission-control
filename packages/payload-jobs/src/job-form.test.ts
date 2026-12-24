import { describe, expect, it } from 'vitest'

import { descriptionToText, parseJobForm, textToDescription } from './job-form'

describe('job form parsing @S-026', () => {
  it('needs a title and a job type, and nothing else while the job is a draft', () => {
    expect(parseJobForm({}).problems).toEqual([
      { field: 'title', message: 'Enter a job title.' },
      { field: 'jobType', message: 'Choose a job type.' },
    ])
    expect(parseJobForm({ jobType: '3', title: '  Barista \n ' })).toMatchObject({ input: { applyOnline: true, categories: [], salaryBand: null, title: 'Barista' }, problems: [] })
  })

  it('asks for a category only when the site requires one @S-028', () => {
    const body = { jobType: 3, title: 'Barista' }

    expect(parseJobForm(body, { requireCategory: true }).problems).toEqual([{ field: 'categories', message: 'Choose at least one category.' }])
    expect(parseJobForm({ ...body, categories: ['4'] }, { requireCategory: true }).problems).toEqual([])
    expect(parseJobForm(body, { requireCategory: false }).problems).toEqual([])
    // A category made only of values that are not ids is no category.
    expect(parseJobForm({ ...body, categories: ['x y'] }, { requireCategory: true }).problems).toHaveLength(1)
  })

  it('reads an optional salary band as an id and reports a bad one by field @S-029', () => {
    expect(parseJobForm({ jobType: 1, salaryBand: '8', title: 'x' }).input.salaryBand).toBe(8)
    expect(parseJobForm({ jobType: 1, salaryBand: '', title: 'x' }).input.salaryBand).toBeNull()
    expect(parseJobForm({ jobType: 1, salaryBand: '../x', title: 'x' }).problems).toEqual([{ field: 'salaryBand', message: 'Choose a salary band from the list.' }])
  })

  it('turns the ids a form sends as text into the numbers the CMS uses, without duplicates', () => {
    const { input } = parseJobForm({ categories: ['3', 3, '4', 'x y', 5.5], jobType: '7', location: ['9'], title: 'x' })

    expect(input).toMatchObject({ categories: [3, 4], jobType: 7, location: [9] })
  })

  it('reports a bad email, a bad web address and a bad job type by field', () => {
    const { problems } = parseJobForm({ applicationsRecipient: 'a@', companyUrl: 'ftp://x', jobType: '../x', title: 'x' })

    expect(problems.map((problem) => problem.field).sort()).toEqual(['applicationsRecipient', 'companyUrl', 'jobType'])
  })

  it('lowercases the applications address, trims and caps long text, and drops fields the form does not own', () => {
    const { input } = parseJobForm({
      applicationsRecipient: ' Jobs@Example.TEST ',
      description: 'x'.repeat(30_000),
      plan: 4,
      status: 'published',
      tenant: 2,
      title: 't'.repeat(500),
    })

    expect(input.applicationsRecipient).toBe('jobs@example.test')
    expect(input.description).toHaveLength(20_000)
    expect(input.title).toHaveLength(200)
    expect(Object.keys(input)).not.toContain('status')
    expect(Object.keys(input)).not.toContain('plan')
    expect(Object.keys(input)).not.toContain('tenant')
  })

  it('treats applyOnline as on unless it is explicitly false', () => {
    expect(parseJobForm({ applyOnline: false, title: 'x' }).input.applyOnline).toBe(false)
    expect(parseJobForm({ title: 'x' }).input.applyOnline).toBe(true)
  })
})

describe('job description text @S-027', () => {
  it('round-trips paragraphs and line breaks', () => {
    const text = 'First paragraph.\n\nSecond line one\nsecond line two'

    expect(descriptionToText(textToDescription(text))).toEqual({ plain: true, text })
  })

  it('makes an empty description for empty text and reads a textarea string as it is', () => {
    expect(descriptionToText(textToDescription('')).text).toBe('')
    expect(descriptionToText('plain string')).toEqual({ plain: true, text: 'plain string' })
    expect(descriptionToText(null)).toEqual({ plain: true, text: '' })
  })

  const rich = [
    'About the role',
    '## What you will do',
    '- Roast **fresh** beans\n- Train *new* staff',
    '1. Apply online\n2. Interview',
    '### Contact',
    'Email [the team](https://example.com/jobs) or [us](mailto:jobs@example.com).',
  ].join('\n\n')

  it('turns headings, lists, bold, italic and links into Lexical and back, unchanged', () => {
    type Node = { children: Node[]; format?: number; listType?: string; tag?: string; text?: string; type: string }
    const state = textToDescription(rich) as { root: { children: Node[] } }
    const [intro, heading, bullets, numbers, small, contact] = state.root.children

    expect(intro).toMatchObject({ type: 'paragraph' })
    expect(heading).toMatchObject({ tag: 'h2', type: 'heading' })
    expect(small).toMatchObject({ tag: 'h3', type: 'heading' })
    expect(bullets).toMatchObject({ listType: 'bullet', tag: 'ul', type: 'list' })
    expect(bullets!.children.map((item) => item.type)).toEqual(['listitem', 'listitem'])
    expect(bullets!.children[0]!.children.find((node) => node.format === 1)).toMatchObject({ text: 'fresh' })
    expect(bullets!.children[1]!.children.find((node) => node.format === 2)).toMatchObject({ text: 'new' })
    expect(numbers).toMatchObject({ listType: 'number', tag: 'ol' })
    expect(contact!.children.filter((node) => node.type === 'link')).toHaveLength(2)

    expect(descriptionToText(state)).toEqual({ plain: true, text: rich })
  })

  it('keeps a typed marker as text when it is escaped, and escapes one that was stored as text', () => {
    const stored = textToDescription('\\- not a list\n\\## not a heading\n2 \\* 3 = 6')
    const { plain, text } = descriptionToText(stored)

    expect(JSON.stringify(stored)).toContain('- not a list')
    expect(JSON.stringify(stored)).toContain('## not a heading')
    expect(JSON.stringify(stored)).not.toContain('"listitem"')
    expect(plain).toBe(true)
    // What the form shows is what saves it back the same: no drift on an unchanged save.
    expect(descriptionToText(textToDescription(text)).text).toBe(text)
  })

  it('only makes links of web and mail addresses, never script ones', () => {
    const state = textToDescription('[x](javascript:alert(1)) [ok](https://example.com) [y](data:text/html,hi)')
    const links = JSON.stringify(state).match(/"url":"[^"]*"/g)

    expect(links).toEqual(['"url":"https://example.com"'])
    expect(JSON.stringify(state)).toContain('[x](javascript:alert(1))')
  })

  it('says when a description holds anything the markup cannot keep', () => {
    const text = (value: string, format = 0) => ({ format, text: value, type: 'text' })
    const wrap = (...children: unknown[]) => ({ root: { children, type: 'root' } })
    const paragraph = (...children: unknown[]) => ({ children, type: 'paragraph' })

    const underline = wrap(paragraph(text('U', 8)))
    const h1 = wrap({ children: [text('H')], tag: 'h1', type: 'heading' })
    const openInNewTab = wrap(paragraph({ children: [text('x')], fields: { linkType: 'custom', newTab: true, url: 'https://example.com' }, type: 'link' }))
    const nested = wrap({ children: [{ children: [text('a'), { children: [], listType: 'bullet', type: 'list' }], type: 'listitem' }], listType: 'bullet', type: 'list' })
    const image = wrap({ type: 'upload' })

    for (const description of [underline, h1, openInNewTab, nested, image]) expect(descriptionToText(description).plain).toBe(false)
    // What it cannot keep still shows its words.
    expect(descriptionToText(h1).text).toBe('H')
  })

  it('never puts markup into the structure: text stays text', () => {
    const state = textToDescription('<script>alert(1)</script>') as { root: { children: { children: { text: string; type: string }[] }[] } }

    expect(state.root.children[0]!.children[0]).toMatchObject({ text: '<script>alert(1)</script>', type: 'text' })
  })
})
