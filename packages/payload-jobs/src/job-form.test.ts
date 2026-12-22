import { describe, expect, it } from 'vitest'

import { descriptionToText, parseJobForm, textToDescription } from './job-form'

describe('job form parsing @S-026', () => {
  it('needs a title and nothing else while the job is a draft', () => {
    expect(parseJobForm({}).problems).toEqual([{ field: 'title', message: 'Enter a job title.' }])
    expect(parseJobForm({ title: '  Barista \n ' })).toMatchObject({ input: { applyOnline: true, categories: [], title: 'Barista' }, problems: [] })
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

describe('job description text @S-026', () => {
  it('round-trips paragraphs and line breaks', () => {
    const text = 'First paragraph.\n\nSecond line one\nsecond line two'

    expect(descriptionToText(textToDescription(text))).toEqual({ plain: true, text })
  })

  it('makes an empty description for empty text and reads a textarea string as it is', () => {
    expect(descriptionToText(textToDescription('')).text).toBe('')
    expect(descriptionToText('plain string')).toEqual({ plain: true, text: 'plain string' })
    expect(descriptionToText(null)).toEqual({ plain: true, text: '' })
  })

  it('says when a description holds anything a text box would flatten', () => {
    const bold = { root: { children: [{ children: [{ format: 1, text: 'Bold', type: 'text' }], type: 'paragraph' }] } }
    const heading = { root: { children: [{ children: [{ text: 'H', type: 'text' }], type: 'heading' }] } }
    const link = { root: { children: [{ children: [{ children: [], type: 'link' }], type: 'paragraph' }] } }

    for (const description of [bold, heading, link]) expect(descriptionToText(description).plain).toBe(false)
  })

  it('never puts markup into the structure: text stays text', () => {
    const state = textToDescription('<script>alert(1)</script>') as { root: { children: { children: { text: string; type: string }[] }[] } }

    expect(state.root.children[0]!.children[0]).toMatchObject({ text: '<script>alert(1)</script>', type: 'text' })
  })
})
