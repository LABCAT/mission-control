import type { Config } from 'payload'
import { describe, expect, it } from 'vitest'

import {
  docIDForDatabase,
  GLOBAL_VIEW_REDIRECT_COMPONENT_PATH,
  redirectPropNames,
  withGlobalViewRedirectFix,
} from './global-view-redirect'

const PLUGIN_PATH = '@payloadcms/plugin-multi-tenant/rsc#GlobalViewRedirect'

describe('global view redirect repair @S-400', () => {
  it('reads the URL id as a number when the database uses numbers', () => {
    expect(docIDForDatabase('12', 'number')).toBe(12)
    expect(docIDForDatabase('12', 'text')).toBe('12')
    expect(docIDForDatabase('abc', 'number')).toBe('abc')
    expect(docIDForDatabase('1e3', 'number')).toBe('1e3')
    expect(docIDForDatabase(undefined, 'number')).toBeUndefined()
  })

  it('passes the prop names the plugin’s component reads, from the ones its config sets', () => {
    expect(redirectPropNames({ tenantsArrayFieldName: 'tenants', tenantsArrayTenantFieldName: 'tenant' })).toEqual({
      tenantArrayFieldName: 'tenants',
      tenantArrayTenantFieldName: 'tenant',
    })
    expect(redirectPropNames({ tenantArrayFieldName: 'memberships', tenantsArrayFieldName: 'tenants' })).toMatchObject({
      tenantArrayFieldName: 'memberships',
    })
  })

  it('swaps only the plugin’s redirect action, keeping its props', () => {
    const serverProps = { globalSlugs: ['site-settings'], tenantFieldName: 'tenant' }
    const config = {
      admin: {
        components: {
          actions: ['other-action', { path: PLUGIN_PATH, serverProps }, { path: 'x#Y' }],
          beforeNav: ['nav'],
        },
      },
    } as unknown as Config

    const { admin } = withGlobalViewRedirectFix(config)

    expect(admin?.components?.actions).toEqual([
      'other-action',
      { path: GLOBAL_VIEW_REDIRECT_COMPONENT_PATH, serverProps },
      { path: 'x#Y' },
    ])
    expect(admin?.components?.beforeNav).toEqual(['nav'])
  })

  it('leaves a config without the redirect alone', () => {
    expect(withGlobalViewRedirectFix({ admin: {} } as Config).admin?.components?.actions).toBeUndefined()
  })
})
