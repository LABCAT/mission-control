import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  DEFAULT_PAYLOAD_JOBS_SLUGS,
} from '../slugs'
import {
  canViewHelp,
  HELP_VIEW_PATH,
  helpCoverage,
  helpPath,
  helpSectionID,
  helpSections,
  helpSectionsFor,
} from './help'
import { adminViewPath, reportsPath } from './links'
import { HELP_SCREENSHOTS } from './screenshots'

const configFor = (slugs: Record<string, string> = {}, admin = 'admin', reports = true) => ({
  admin: { components: { views: reports ? { reports: { Component: 'reports', path: '/reports' } } : {} } },
  custom: { payloadJobs: { slugs: { ...DEFAULT_PAYLOAD_JOBS_SLUGS, ...slugs } } },
  routes: { admin },
})

describe('site manager help @S-398', () => {
  it('ships a real capture for every guide, in the screenshots folder and the view’s map', () => {
    const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'screenshots')
    const names = helpSections(DEFAULT_PAYLOAD_JOBS_SLUGS).map((entry) => entry.screenshot?.src ?? '')

    expect(new Set(names).size).toBe(names.length)
    for (const name of names) {
      expect(name, 'screenshot file name').toMatch(/^[a-z-]+\.png$/)
      // PNG signature: a real image, not an empty placeholder file.
      expect(readFileSync(resolve(dir, name)).subarray(0, 8).toString('hex'), name).toBe('89504e470d0a1a0a')
    }
    expect(new Set(Object.keys(HELP_SCREENSHOTS))).toEqual(new Set(names))
  })

  it('covers every PJ-113 topic with steps and a screenshot', () => {
    const sections = helpSections(DEFAULT_PAYLOAD_JOBS_SLUGS)
    const titles = sections.map((entry) => entry.title)

    expect(titles).toEqual([
      'Jobs',
      'Organisation pages',
      'Orders and invoices (Xero)',
      'Credits',
      'Coupons',
      'Pages, blocks and menus',
      'Job alerts',
      'Reports',
      'Site settings and analytics',
      'Privacy and deletion requests',
      'Emails (quick reference)',
    ])
    // Each guide is followable on its own: numbered steps, a link onward, and a named screenshot.
    for (const entry of sections) {
      expect(entry.steps.length, entry.title).toBeGreaterThanOrEqual(4)
      expect(entry.links.length, entry.title).toBeGreaterThan(0)
      expect(entry.screenshot?.alt, entry.title).toBeTruthy()
    }
    // Every guide has its capture; none is owed.
    expect(helpCoverage(DEFAULT_PAYLOAD_JOBS_SLUGS).filter((line) => line.endsWith(': screenshot'))).toEqual([])
  })

  it('stays tenant-neutral: no hard-coded site, currency or sender', () => {
    const text = helpSections(DEFAULT_PAYLOAD_JOBS_SLUGS)
      .flatMap((entry) => [entry.intro, ...entry.steps, entry.tip ?? ''])
      .join(' ')
      .toLowerCase()

    for (const forbidden of ['vwok', 'vanuatu', 'vatu', 'vt ', 'ycv', '.vu']) {
      expect(text, forbidden).not.toContain(forbidden)
    }
  })

  it('only a site manager or a super admin may read it', () => {
    expect(canViewHelp({ role: 'super-admin' })).toBe(true)
    expect(canViewHelp({ role: 'user', tenants: [{ role: 'tenant-admin', tenant: 1 }] })).toBe(true)
    expect(canViewHelp({ role: 'user', tenants: [{ role: 'editor', tenant: 1 }] })).toBe(true)
    expect(canViewHelp({ role: 'user', tenants: [{ role: 'employer', tenant: 1 }] })).toBe(false)
    expect(canViewHelp({ role: 'user', tenants: [{ role: 'seeker', tenant: 1 }] })).toBe(false)
    expect(canViewHelp({ role: 'user' })).toBe(false)
    expect(canViewHelp(null)).toBe(false)
    expect(canViewHelp(undefined)).toBe(false)
  })

  it('links use the resolved slugs and the host admin route, never hard-coded ones', () => {
    const renamed = helpSectionsFor(configFor({ jobs: 'vacancies', orders: 'purchases' }, 'cms'), [
      'vacancies',
      'purchases',
      'organisations',
    ])
    const hrefs = renamed.flatMap((entry) => entry.links.map((link) => link.href))

    expect(hrefs).toContain('/cms/collections/vacancies')
    expect(hrefs).toContain('/cms/collections/purchases')
    expect(hrefs).not.toContain('/admin/collections/jobs')
    // A collection the host does not have is dropped, not linked to a dead admin route.
    expect(hrefs.some((href) => href.includes('pages'))).toBe(false)
    expect(renamed.find((entry) => entry.title === 'Reports')?.links).toEqual([
      { href: '/cms/reports', label: 'Reports' },
    ])
  })

  it('shows the Reports link only when the reports view is registered', () => {
    const links = (config: ReturnType<typeof configFor>) =>
      helpSectionsFor(config).find((entry) => entry.title === 'Reports')?.links ?? []

    expect(links(configFor({}, 'admin', true))).toEqual([{ href: '/admin/reports', label: 'Reports' }])
    expect(links(configFor({}, 'admin', false))).toEqual([])
  })

  it('anchors, the help path and the reports path all build from the host route', () => {
    expect(helpSectionID('Orders and invoices (Xero)')).toBe('help-orders-and-invoices-xero')
    expect(HELP_VIEW_PATH).toBe('/help')
    expect(helpPath('admin')).toBe('/admin/help')
    expect(helpPath('/cms/')).toBe('/cms/help')
    expect(adminViewPath('admin', 'help')).toBe('/admin/help')
    expect(reportsPath('cms')).toBe('/cms/reports')
  })
})
