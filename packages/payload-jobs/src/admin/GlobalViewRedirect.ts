import type { ServerProps } from 'payload'
import { GlobalViewRedirect as MultiTenantGlobalViewRedirect } from '@payloadcms/plugin-multi-tenant/rsc'

import { docIDForDatabase, redirectPropNames } from './global-view-redirect'

/**
 * The multi-tenant plugin's redirect for single-document collections, reading the id in the URL
 * as the database's own kind of id. See `global-view-redirect.ts` (PJ-136). Kept apart from it
 * because this file loads the plugin's admin components, which the config must not.
 */
export const GlobalViewRedirect = (args: ServerProps & Record<string, unknown>): Promise<void> =>
  MultiTenantGlobalViewRedirect({
    ...args,
    ...redirectPropNames(args),
    docID: docIDForDatabase(args.docID, (args.payload?.db as { defaultIDType?: string } | undefined)?.defaultIDType),
  } as never)
