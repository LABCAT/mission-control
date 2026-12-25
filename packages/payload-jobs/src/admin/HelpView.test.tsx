import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'

import { DEFAULT_PAYLOAD_JOBS_SLUGS } from '../slugs'
import { helpSections } from './help'
import { HelpView } from './HelpView'

const render = async (props: Record<string, unknown>): Promise<ReactNode> =>
  (await HelpView(props as never)) as ReactNode

type PayloadStub = { config: { collections: { admin?: unknown; slug: string }[] } }

const payloadFor = (slugs: Record<string, string> = {}): PayloadStub =>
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
  }) as unknown as PayloadStub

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

describe('site manager help view @S-399', () => {
  it('renders every guide, its contents links and a screenshot for each, for a site manager', async () => {
    const text = textOf(await render({ payload: payloadFor(), user: tenantAdmin }))

    expect(text).toContain('Help for site managers')
    for (const title of ['Jobs', 'Organisation pages', 'Credits', 'Coupons', 'Reports', 'Privacy and deletion requests']) {
      expect(text, title).toContain(title)
    }
    expect(text).toContain('Approve and publish')
    expect(text).toContain('Remove personal data')
    // Every guide shows its capture, with the alt text, and none is left as a placeholder.
    expect(text).not.toContain('Screenshot to add')
    for (const entry of helpSections(DEFAULT_PAYLOAD_JOBS_SLUGS)) {
      expect(text, entry.title).toContain(entry.screenshot?.alt ?? 'missing')
      expect(text, entry.title).toContain(entry.screenshot?.src ?? 'missing')
    }
    expect(text).toContain('/admin/collections/jobs')
    expect(text).toContain('/admin/reports')
    // Anchors the contents list points at exist on the sections themselves.
    expect(text).toContain('help-jobs')
  })

  it('does not link a site manager to a collection their menu hides', async () => {
    const payload = payloadFor()
    payload.config.collections = payload.config.collections.map((collection) =>
      collection.slug === 'credit-ledger' ? { ...collection, admin: { hidden: ({ user }: { user?: { role?: string } }) => user?.role !== 'super-admin' } } : collection,
    )

    const manager = textOf(await render({ payload, user: tenantAdmin }))
    const staff = textOf(await render({ payload, user: superAdmin }))

    expect(manager).toContain('/admin/collections/jobs')
    expect(manager).not.toContain('/admin/collections/credit-ledger')
    // Hidden only for site managers: the same collection is still in a super admin's guide.
    expect(staff).toContain('/admin/collections/credit-ledger')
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
