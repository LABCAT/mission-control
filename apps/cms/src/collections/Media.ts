import type { CollectionConfig } from 'payload'

import { mediaOwnerFieldAccess, setMediaOwner } from '@mission-control/payload-jobs'
import { createFolderField, createTagField } from 'payload'

export const Media: CollectionConfig = {
  slug: 'media',
  access: {
    read: () => true,
  },
  hooks: { beforeChange: [setMediaOwner] },
  fields: [
    {
      name: 'alt',
      type: 'text',
      required: true,
    },
    createFolderField({ relationTo: 'folders' }),
    createTagField({ relationTo: 'tags' }),
    // mission-control: the owning organisation (PJ-135). Employers may update or delete only
    // their own organisation's files; files with no owner are staff-only.
    {
      name: 'organisation',
      type: 'relationship',
      access: { create: mediaOwnerFieldAccess, update: mediaOwnerFieldAccess },
      admin: { description: 'Who may edit or delete this file besides staff. Empty: staff only.' },
      index: true,
      relationTo: 'organisations',
    },
    // mission-control: WordPress attachment ID, for the importer.
    { name: 'legacyId', type: 'number', index: true },
  ],
  // mission-control: images only (documents have their own collection); variants come from
  // the sharp transformer in src/media.ts.
  upload: { mimeTypes: ['image/*'] },
}
