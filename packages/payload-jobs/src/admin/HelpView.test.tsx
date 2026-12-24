import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'

import { DEFAULT_PAYLOAD_JOBS_SLUGS } from '../slugs'
import { HelpView } from './HelpView'

const render = async (props: Record<string, unknown>): Promise<ReactNode> =>
  (await HelpView(props as never)) as ReactNode

const payloadFor = (slugs: Record<string, string> = {}) =>
  ({
    config: {
      collections: [
        { slug: 'jobs' },
        { slug: 'organisations' },
        { slug: 'orders' },
        { slug: 'pages' },
        { slug: 'menus' },
        { slug: 'coupons' },
        { slug: 'credit-ledger' },
        { slug: 'site-settings' },
        { slug: 'plans' },
        { slug: 'media' },
        { slug: 'users' },
        { slug: 'email-templates' },
        { slug: 'email-log' },
      ],
      custom: { payloadJobs: { slugs: { ...DEFAULT_PAYLOAD_JOBS_SLUGS, ...slugs } } },
      admin: { components: { views: { reports: { Component: 'reports', path: '/reports' } } } },
      routes: { admin: 'admin' },
    },
  }) as never

const tenantAdmin = { role: 'user', tenants: [{ role: 'tenant-admin', tenant: 1 }] }
const superAdmin = { role: 'super-admin', tenants: [] }

/** The text (and href props) an element tree renders, without needing a DOM. */
const textOf = (node: ReactNode): string => {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')

  const { props } = node as { props: Record<string, unknown> }
  const own = Object.entries(props)
    .filter(([key]) => key !== 'children' && key !== 'style')
    .flatMap(([, value]) => (typeof value === 'string' || typeof value === 'number' ? [String(value)] : []))

  return [...own, textOf(props.children as ReactNode)].join(' ')
}

describe('site manager help view @S-398', () => {
  it('renders every guide, its contents links and screenshot placeholders for a site manager', async () => {
    const text = textOf(await render({ payload: payloadFor(), user: tenantAdmin }))

    expect(text).toContain('Help for site managers')
    for (const title of ['Jobs', 'Organisation pages', 'Credits', 'Coupons', 'Reports', 'Privacy and deletion requests']) {
      expect(text, title).toContain(title)
    }
    expect(text).toContain('Approve and publish')
    expect(text).toContain('Remove personal data')
    expect(text).toContain('Screenshot to add')
    expect(text).toContain('/admin/collections/jobs')
    expect(text).toContain('/admin/reports')
    // Anchors the contents list points at exist on the sections themselves.
    expect(text).toContain('help-jobs')
  })

  it('renders for a super admin too, with renamed collections in the links', async () => {
    const text = textOf(await render({ payload: payloadFor({ jobs: 'vacancies' }), user: superAdmin }))

    // Collections list still names the default slug, so the jobs link is filtered out rather
    // than pointing at the renamed collection by its old name.
    expect(text).toContain('Help for site managers')
    expect(text).not.toContain('/admin/collections/jobs')
  })

  it('refuses employers, seekers and signed-out visitors without leaking the guides', async () => {
    for (const user of [
      { role: 'user', tenants: [{ role: 'employer', tenant: 1 }] },
      { role: 'user', tenants: [{ role: 'seeker', tenant: 1 }] },
      null,
    ]) {
      const text = textOf(await render({ payload: payloadFor(), user }))

      expect(text).toContain('Sign in as a site manager')
      expect(text).not.toContain('Approve and publish')
    }
  })
})
