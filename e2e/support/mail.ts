import type { APIRequestContext } from '@playwright/test'
import { expect } from '@playwright/test'

import { MAIL_URL } from './stack'

export type Mail = { html?: string; subject: string; text?: string; to: string[]; receivedAt: string }

const stripTags = (html: string): string =>
  html.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ')

/** The readable body: the text part when there is one, else the HTML with its tags removed. */
export const bodyOf = (mail: Mail): string => mail.text?.trim() || stripTags(mail.html ?? '')

/**
 * The CMS redirects every non-production email to one inbox and puts the real recipient in the
 * subject (`[e2e → someone@example.com] Subject`), so a message is found by the address in its
 * subject. Polls the dev inbox, never sleeps.
 */
export const waitForMail = async (
  request: APIRequestContext,
  { after = '', subject, to }: { after?: string; subject?: RegExp; to: string },
): Promise<Mail> => {
  let found: Mail | undefined
  await expect
    .poll(
      async () => {
        const response = await request.get(`${MAIL_URL}/messages`)
        const all = (await response.json()) as Mail[]
        found = all
          .filter((mail) => mail.receivedAt > after && mail.subject.includes(to) && (!subject || subject.test(mail.subject)))
          .at(-1)
        return found ? 'found' : `no mail for ${to} yet (${all.length} in the inbox: ${all.map((m) => m.subject).join(' | ')})`
      },
      { intervals: [500, 1000, 2000], message: `an email to ${to}`, timeout: 60_000 },
    )
    .toBe('found')
  return found as Mail
}

/** The six-digit sign-in code in a sign-in email. */
export const codeIn = (mail: Mail): string => {
  const match = /(?<![\d#])(\d{6})(?!\d)/.exec(bodyOf(mail))
  if (!match) throw new Error(`No six-digit code in: ${bodyOf(mail).slice(0, 300)}`)
  return match[1] as string
}

/** The first link in a message whose path starts with `pathPrefix`, as a path and query on the site. */
export const linkPathIn = (mail: Mail, pathPrefix: string): string => {
  const source = `${mail.html ?? ''} ${mail.text ?? ''}`
  const pattern = new RegExp(`https?://[^\\s"'<>]+(${pathPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\s"'<>]*)`)
  const match = pattern.exec(source)
  if (!match) throw new Error(`No ${pathPrefix} link in: ${bodyOf(mail).slice(0, 300)}`)
  return (match[1] as string).replace(/&amp;/g, '&')
}
