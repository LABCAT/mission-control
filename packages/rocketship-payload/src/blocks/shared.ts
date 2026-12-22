import type { Field, TextField, TextFieldSingleValidation } from 'payload'

import { safeHref } from '../href'

const HREF_MESSAGE =
  'Use a relative path starting with "/", an anchor (#), a query (?), or an http, https, mailto or tel link.'

/** A link destination field with the same URL policy as the renderers. */
export const hrefField = ({ required = true }: { required?: boolean } = {}): TextField => ({
  name: 'href',
  type: 'text',
  required,
  hooks: {
    beforeValidate: [({ value }) => (typeof value === 'string' ? value.trim() : value)],
  },
  validate: ((value) => {
    if (value === null || value === undefined) return true
    if (typeof value === 'string' && value.trim() === '') return true
    return safeHref(value) ? true : HREF_MESSAGE
  }) satisfies TextFieldSingleValidation,
})

/** The fields of one button/link, shared by the hero, cards, feature boxes and CTA. */
export const linkFields: Field[] = [
  {
    name: 'label',
    type: 'text',
    required: true,
  },
  hrefField(),
  {
    name: 'variant',
    type: 'select',
    defaultValue: 'primary',
    options: [
      { label: 'Primary', value: 'primary' },
      { label: 'Secondary', value: 'secondary' },
    ],
  },
]

const filled = (value: unknown): boolean => typeof value === 'string' && value.trim() !== ''

const optionalHrefField = (): TextField => {
  const href = hrefField({ required: false })
  const checkHref = href.validate as unknown as TextFieldSingleValidation

  return {
    ...href,
    validate: ((value, options) =>
      !filled(value) && filled((options.siblingData as { label?: unknown } | undefined)?.label)
        ? 'Add the link destination, or clear the text.'
        : checkHref(value, options)) satisfies TextFieldSingleValidation,
  } as TextField
}

/**
 * The fields of an optional link. Both the text and the destination may be left empty, so an
 * item with no link validates (the legacy home page's feature boxes have none, PJ-67). A link
 * that is half filled in is still refused.
 */
const optionalLinkFields: Field[] = [
  {
    name: 'label',
    type: 'text',
    validate: ((value, { siblingData }) =>
      !filled(value) && filled((siblingData as { href?: unknown } | undefined)?.href)
        ? 'Add the link text, or clear the destination.'
        : true) satisfies TextFieldSingleValidation,
  },
  optionalHrefField(),
  linkFields[2]!,
]

/** A single optional link, for card and feature-box items. */
export const linkField: Field = {
  name: 'link',
  type: 'group',
  fields: optionalLinkFields,
}


/** The array of links a hero or CTA can show. */
export const linksField: Field = {
  name: 'links',
  type: 'array',
  maxRows: 3,
  fields: linkFields,
}

export type MediaBlockOptions = {
  /** The host's upload collection. Defaults to `media`. */
  mediaSlug?: string
}
