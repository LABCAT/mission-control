import { describe, expect, it } from 'vitest'

import {
  isDisposableEmail,
  normaliseOrganisationName,
  organisationSlugOf,
  sameOrganisationName,
} from './employer-signup-rules'
import {
  DEFAULT_EMPLOYER_SIGNUP_SETTINGS,
  parseDomainList,
  readEmployerSignupSettings,
} from './employer-signup-settings'

describe('normaliseOrganisationName @S-062', () => {
  it('treats case, spacing, punctuation and accents as the same name @S-062', () => {
    const key = normaliseOrganisationName('Vanuatu Brewing')

    expect(normaliseOrganisationName('  VANUATU   brewing ')).toBe(key)
    expect(normaliseOrganisationName('Vanuatu-Brewing')).toBe(key)
    expect(normaliseOrganisationName('Vânuatu Brewîng')).toBe(key)
  })

  it('drops trailing legal suffixes, so a company matches itself with and without one @S-062', () => {
    const key = normaliseOrganisationName('Vanuatu Brewing')

    for (const name of ['Vanuatu Brewing Ltd.', 'Vanuatu Brewing (Pty) Limited', 'The Vanuatu Brewing Co']) {
      expect(normaliseOrganisationName(name)).toBe(key)
    }
  })

  it('reads & as and @S-062', () => {
    expect(normaliseOrganisationName('Smith & Sons')).toBe(normaliseOrganisationName('Smith and Sons'))
  })

  it('keeps names that only look alike apart @S-062', () => {
    expect(sameOrganisationName('Vanuatu Brewing', 'Vanuatu Brewery')).toBe(false)
    expect(sameOrganisationName('Port Vila Hotel', 'Port Vila Hostel')).toBe(false)
  })

  it('never matches an empty key, so a name of only symbols or suffixes is not a duplicate of another @S-062', () => {
    expect(normaliseOrganisationName('!!!')).toBe('')
    expect(sameOrganisationName('!!!', '???')).toBe(false)
    expect(sameOrganisationName(undefined, undefined)).toBe(false)
    // The last word left is never removed, so "Ltd" alone is still a name.
    expect(normaliseOrganisationName('Ltd')).toBe('ltd')
  })
})

describe('normaliseOrganisationName in other scripts @S-062', () => {
  it('keys a name in any script on itself, so it is never empty @S-062', () => {
    expect(normaliseOrganisationName('日本')).toBe('日本')
    expect(normaliseOrganisationName('شركة النور')).not.toBe('')
    expect(normaliseOrganisationName('Ελλάδα Ltd')).toBe(normaliseOrganisationName('ελλαδα'))
  })

  it('tells different non-Latin names apart, and matches the same one @S-062', () => {
    expect(sameOrganisationName('日本', '日本')).toBe(true)
    expect(sameOrganisationName('日本', '日 本')).toBe(true)
    expect(sameOrganisationName('日本', '中国')).toBe(false)
    // A voiced kana is a different letter from the plain one.
    expect(sameOrganisationName('かい', 'がい')).toBe(false)
  })
})

describe('organisationSlugOf', () => {
  it('makes a slug the organisation validator accepts', () => {
    expect(organisationSlugOf('Vanuatu Brewing Ltd.')).toBe('vanuatu-brewing-ltd')
    expect(organisationSlugOf('Smith & Sons')).toBe('smith-and-sons')
    expect(organisationSlugOf('日本')).toBe('organisation')
    expect(organisationSlugOf('a'.repeat(200))).toHaveLength(80)
  })
})

describe('isDisposableEmail @S-391', () => {
  it('blocks the known throwaway domains and their subdomains @S-391', () => {
    expect(isDisposableEmail('someone@mailinator.com')).toBe(true)
    expect(isDisposableEmail('SOMEONE@Mailinator.COM')).toBe(true)
    expect(isDisposableEmail('someone@box.mailinator.com')).toBe(true)
  })

  it('lets normal and look-alike domains through @S-391', () => {
    expect(isDisposableEmail('someone@gmail.com')).toBe(false)
    expect(isDisposableEmail('someone@notmailinator.com')).toBe(false)
    expect(isDisposableEmail('someone@mailinator.com.au')).toBe(false)
    expect(isDisposableEmail('no-at-sign')).toBe(false)
  })

  it('adds the tenant’s own list @S-391', () => {
    expect(isDisposableEmail('a@spam.example', ['spam.example'])).toBe(true)
    expect(isDisposableEmail('a@spam.example')).toBe(false)
  })
})

describe('employer sign-up settings @S-062', () => {
  it('defaults to vwok’s behaviour: flag and ask, members allowed, disposable blocked @S-062', () => {
    expect(readEmployerSignupSettings(undefined)).toEqual(DEFAULT_EMPLOYER_SIGNUP_SETTINGS)
    expect(readEmployerSignupSettings({ employerSignup: {} })).toEqual(DEFAULT_EMPLOYER_SIGNUP_SETTINGS)
    expect(DEFAULT_EMPLOYER_SIGNUP_SETTINGS).toMatchObject({
      allowMembers: true,
      blockDisposableEmails: true,
      defaultKind: 'employer',
      duplicateHandling: 'flag-and-ask',
    })
  })

  it('reads a tenant’s overrides and ignores values it does not know @S-062', () => {
    const settings = readEmployerSignupSettings({
      employerSignup: {
        allowMembers: false,
        blockDisposableEmails: false,
        defaultKind: 'agency',
        duplicateHandling: 'flag',
        extraDisposableDomains: 'Spam.example\n@junk.test, nonsense',
        inviteDays: 3,
        joinRequestDays: 'soon',
      },
    })

    expect(settings).toMatchObject({
      allowMembers: false,
      blockDisposableEmails: false,
      defaultKind: 'agency',
      duplicateHandling: 'flag',
      extraDisposableDomains: ['spam.example', 'junk.test'],
      inviteDays: 3,
      joinRequestDays: 14,
    })
    expect(readEmployerSignupSettings({ employerSignup: { duplicateHandling: 'delete', defaultKind: 'x' } }))
      .toMatchObject({ defaultKind: 'employer', duplicateHandling: 'flag-and-ask' })
  })

  it('caps the invite window', () => {
    expect(readEmployerSignupSettings({ employerSignup: { inviteDays: 5000 } }).inviteDays).toBe(90)
    expect(readEmployerSignupSettings({ employerSignup: { inviteDays: 0 } }).inviteDays).toBe(7)
  })

  it('parses domain lists', () => {
    expect(parseDomainList('a.test, b.test\nA.test')).toEqual(['a.test', 'b.test'])
    expect(parseDomainList(undefined)).toEqual([])
  })
})
