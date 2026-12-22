/**
 * The pure rules of employer sign-up (PJ-29): when two organisation names are "the same", which
 * email domains are throwaway, and how a name becomes a URL slug. No I/O, so they are unit tested.
 */

/** Words that say what kind of company it is, not which one: dropped at the end of a name. */
const LEGAL_SUFFIXES = new Set([
  'co',
  'company',
  'corp',
  'corporation',
  'inc',
  'incorporated',
  'limited',
  'llc',
  'ltd',
  'pty',
  'sarl',
  'the',
])

/**
 * The comparison key of an organisation name: lower case, accents removed, `&` as "and",
 * punctuation and spaces gone, and legal suffixes (Ltd, Pty Ltd, Limited, Inc, Co.) dropped, so
 * "Vanuatu Brewing Ltd.", "vanuatu  brewing" and "VANUATU BREWING (PTY) LIMITED" all match.
 * An empty key (a name of nothing but symbols) matches nothing.
 */
export const normaliseOrganisationName = (name: unknown): string => {
  if (typeof name !== 'string') return ''

  const words = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    // Recompose, so kana with a voicing mark (が) stay distinct from the plain kana (か).
    .normalize('NFC')
    .toLowerCase()
    .replace(/&/g, ' and ')
    // Letters and digits of any script count, so a name in Japanese, Arabic or Bislama keys on itself.
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)

  // Only trailing suffixes come off, and never the last word left.
  while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1]!)) words.pop()
  // A leading "the" is not part of the name either.
  if (words.length > 1 && words[0] === 'the') words.shift()

  return words.join('')
}

/** True when both names are non-empty and normalise to the same key. */
export const sameOrganisationName = (a: unknown, b: unknown): boolean => {
  const key = normaliseOrganisationName(a)

  return key !== '' && key === normaliseOrganisationName(b)
}

/** A URL slug for an organisation page: lower-case words and single hyphens. */
export const organisationSlugOf = (name: string): string => {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '')

  return slug || 'organisation'
}

/**
 * Well-known throwaway email domains. The list is deliberately short and boring: it stops the
 * common ones, and a site manager adds more in the tenant's settings. A subdomain of a listed
 * domain counts too.
 */
export const DISPOSABLE_EMAIL_DOMAINS: readonly string[] = [
  '10minutemail.com',
  '10minutemail.net',
  '20minutemail.com',
  'discard.email',
  'dispostable.com',
  'emailondeck.com',
  'fakeinbox.com',
  'getairmail.com',
  'getnada.com',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.net',
  'guerrillamail.org',
  'guerrillamailblock.com',
  'harakirimail.com',
  'inboxkitten.com',
  'maildrop.cc',
  'mailinator.com',
  'mailinator.net',
  'mailnesia.com',
  'mailsac.com',
  'mintemail.com',
  'moakt.com',
  'mohmal.com',
  'mytemp.email',
  'sharklasers.com',
  'spam4.me',
  'spamgourmet.com',
  'temp-mail.io',
  'temp-mail.org',
  'tempail.com',
  'tempinbox.com',
  'tempmail.com',
  'tempmail.net',
  'tempmailo.com',
  'throwawaymail.com',
  'trashmail.com',
  'trashmail.de',
  'trashmail.net',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
]

const DISPOSABLE_SET = new Set(DISPOSABLE_EMAIL_DOMAINS)

/** The part after the last `@`, lower case, or null when there is none. */
export const emailDomain = (email: string): null | string => {
  const at = email.lastIndexOf('@')
  const domain = at === -1 ? '' : email.slice(at + 1).trim().toLowerCase()

  return domain || null
}

/**
 * Is this address on a throwaway domain? Checks the built-in list and the tenant's own, and the
 * parent domains of a subdomain (`x.mailinator.com`).
 */
export const isDisposableEmail = (email: string, extraDomains: readonly string[] = []): boolean => {
  const domain = emailDomain(email)
  if (!domain) return false

  const blocked = new Set([...DISPOSABLE_SET, ...extraDomains.map((entry) => entry.toLowerCase())])
  const labels = domain.split('.')

  for (let index = 0; index < labels.length - 1; index++) {
    if (blocked.has(labels.slice(index).join('.'))) return true
  }

  return false
}
