import { describe, expect, it } from 'vitest'

import { organisationView, pageStateOf, parseOrganisationProfile } from './organisation-profile'

describe('organisation profile form @S-059', () => {
  it('reads the fields, trims them, and turns a blank into a cleared field', () => {
    const { input, problems } = parseOrganisationProfile({
      about: '  Coffee  ',
      name: ' Brew Co ',
      phone: '',
      size: '11-50',
      type: 'employer',
      website: ' https://brew.example ',
      x: 'https://x.com/brew',
    })

    expect(problems).toEqual([])
    expect(input).toMatchObject({ about: 'Coffee', name: 'Brew Co', phone: null, size: '11-50', type: 'employer', website: 'https://brew.example' })
    expect(input.socials).toEqual({ facebook: null, instagram: null, linkedin: null, x: 'https://x.com/brew', youtube: null })
  })

  it('needs a name and refuses an unknown type or size and an address that is not a web link', () => {
    const { problems } = parseOrganisationProfile({ name: '', size: 'huge', type: 'cartel', website: 'javascript:alert(1)', youtube: 'ftp://x.example/y' })

    expect(problems.map((problem) => problem.field).sort()).toEqual(['name', 'size', 'socials.youtube', 'type', 'website'])
  })

  it('caps the long text and ignores values that are not text', () => {
    expect(parseOrganisationProfile({ about: 'a'.repeat(5001), name: 'x'.repeat(121) }).problems.map((problem) => problem.field).sort()).toEqual(['about', 'name'])
    const { input, problems } = parseOrganisationProfile({ about: { $ne: '' }, name: 'Brew', phone: 12 })
    expect(problems).toEqual([])
    expect(input).toMatchObject({ about: null, phone: null })
  })

  it('only counts an explicit yes as a request for a public page', () => {
    expect(parseOrganisationProfile({ name: 'a' }).input.requestPublicPage).toBe(false)
    expect(parseOrganisationProfile({ name: 'a', requestPublicPage: 'yes' }).input.requestPublicPage).toBe(false)
    expect(parseOrganisationProfile({ name: 'a', requestPublicPage: true }).input.requestPublicPage).toBe(true)
    expect(parseOrganisationProfile({ name: 'a', requestPublicPage: 'on' }).input.requestPublicPage).toBe(true)
  })
})

describe('billing email field @S-068', () => {
  it('lower-cases a valid address, clears a blank one and refuses the rest', () => {
    expect(parseOrganisationProfile({ billingEmail: ' Ap@Brew.Example ', name: 'a' }).input.billingEmail).toBe('ap@brew.example')
    expect(parseOrganisationProfile({ billingEmail: '', name: 'a' }).input.billingEmail).toBeNull()
    expect(parseOrganisationProfile({ billingEmail: 'nope', name: 'a' }).problems).toEqual([
      { field: 'billingEmail', message: 'Enter a valid email address.' },
    ])
  })
})

describe('public page state @S-065', () => {
  const needs = { needsApproval: true }

  it('is private until asked for, requested while it waits, live only when the site would show it', () => {
    expect(pageStateOf({}, needs)).toBe('private')
    expect(pageStateOf({ listingRequested: true }, needs)).toBe('requested')
    expect(pageStateOf({ listingRequested: true, pageEnabled: true }, needs)).toBe('requested')
    expect(pageStateOf({ approved: true, listingRequested: true, pageEnabled: true }, needs)).toBe('live')
    expect(pageStateOf({ pageEnabled: true }, { needsApproval: false })).toBe('live')
  })

  it('never calls a possible duplicate live', () => {
    expect(pageStateOf({ approved: true, pageEnabled: true, possibleDuplicate: true }, needs)).toBe('private')
  })

  it('shows the form only what it edits', () => {
    const view = organisationView(
      { about: 'x', approved: true, billingEmail: 'a@b.test', id: 3, name: 'N', socials: { facebook: 'https://f.test' }, tenant: 9, trusted: true, xeroContactCode: 'X' },
      'private',
    )

    expect(Object.keys(view).sort()).toEqual(['about', 'billingEmail', 'cover', 'id', 'logo', 'name', 'page', 'phone', 'size', 'slug', 'socials', 'type', 'website'])
    expect(view.socials.facebook).toBe('https://f.test')
  })
})
