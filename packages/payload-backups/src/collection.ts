import type { CollectionConfig } from 'payload'

export const DEFAULT_RUNS_SLUG = 'backup-runs'

/**
 * One row per backup run: progress, sizes and the resume cursor. Written only by the backup code
 * (local API with overrideAccess); readable by whoever `access` allows (super admins).
 */
export const backupRunsCollection = (
  slug: string,
  isAllowed: (args: { req: { user?: unknown } }) => boolean,
): CollectionConfig => ({
  slug,
  access: {
    create: () => false,
    delete: () => false,
    read: isAllowed as never,
    update: () => false,
  },
  admin: { defaultColumns: ['runId', 'status', 'trigger', 'startedAt', 'finishedAt'], group: 'System', hidden: true, useAsTitle: 'runId' },
  fields: [
    { name: 'runId', type: 'text', index: true, required: true, unique: true },
    {
      name: 'status',
      type: 'select',
      defaultValue: 'running',
      index: true,
      options: ['running', 'succeeded', 'partial', 'failed'],
      required: true,
    },
    { name: 'trigger', type: 'select', defaultValue: 'schedule', options: ['schedule', 'manual'], required: true },
    { name: 'phase', type: 'text' },
    { name: 'startedAt', type: 'date', index: true, required: true },
    { name: 'finishedAt', type: 'date' },
    { name: 'lastStepAt', type: 'date' },
    { name: 'error', type: 'textarea' },
    { name: 'dbDocs', type: 'number', defaultValue: 0 },
    { name: 'dbBytes', type: 'number', defaultValue: 0 },
    { name: 'filesChecked', type: 'number', defaultValue: 0 },
    { name: 'filesCopied', type: 'number', defaultValue: 0 },
    { name: 'filesBytes', type: 'number', defaultValue: 0 },
    { name: 'filesFailed', type: 'number', defaultValue: 0 },
    { name: 'alertedAt', type: 'date' },
    { name: 'purgedAt', type: 'date' },
    { name: 'state', type: 'json' },
  ],
  timestamps: true,
  versions: false,
})
