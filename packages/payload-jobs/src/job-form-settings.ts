import type { Field } from 'payload'

/**
 * A tenant's job form rules (S-028): a `jobForm` group on the tenants collection (or the
 * single-tenant settings global). Both switches default to the old site's rule: a job needs a
 * category, and its category can still be changed after the job is posted.
 */

/** The tenant (or settings global) fields these settings live in. */
export type TenantJobFormSource = {
  jobForm?: null | { categoryEditable?: boolean | null; requireCategory?: boolean | null }
}

export type JobFormSettings = {
  /** An employer may change the categories of a live job (a draft is always editable). */
  categoryEditable: boolean
  /** A job needs at least one category before it is saved. */
  requireCategory: boolean
}

export const DEFAULT_JOB_FORM_SETTINGS: JobFormSettings = { categoryEditable: true, requireCategory: true }

/** Only an explicit `false` switches a rule off; unset, null or no tenant keeps the default. */
export const tenantJobFormSettings = (tenant: null | TenantJobFormSource | undefined): JobFormSettings => ({
  categoryEditable: tenant?.jobForm?.categoryEditable !== false,
  requireCategory: tenant?.jobForm?.requireCategory !== false,
})

/** The job form fields, shared by the tenants collection and the single-tenant global. */
export const tenantJobFormField = (condition?: (data: Record<string, unknown>) => boolean): Field => ({
  name: 'jobForm',
  type: 'group',
  admin: {
    ...(condition ? { condition } : {}),
    description: 'What the employer’s job form asks for. Every rule is per site.',
  },
  fields: [
    {
      name: 'requireCategory',
      type: 'checkbox',
      defaultValue: true,
      admin: { description: 'On by default: the form rejects a job with no category.' },
    },
    {
      name: 'categoryEditable',
      type: 'checkbox',
      defaultValue: true,
      admin: {
        description:
          'On by default: an employer can change the categories of a live job (when live edits are allowed). When off, a live job keeps the categories it was posted with.',
      },
    },
  ],
})
