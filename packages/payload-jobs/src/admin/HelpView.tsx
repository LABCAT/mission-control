import type { AdminViewServerProps } from 'payload'

import { canViewHelp, helpSectionsFor, type HelpAccessUser } from './help'

/**
 * Site manager how-to (PJ-113, S-398): a custom admin view at `/admin/help`, written from the
 * finished screens and linked from the dashboard and the nav.
 *
 * Server component, no client JavaScript: Payload renders it inside the admin shell, so plain
 * elements and the admin's own styles are what it uses (the same choice as the dashboard).
 * Content and access come from `help.ts`, so the wording and the links stay testable without a
 * browser and every collection link uses the host's resolved slug (PJ-80).
 *
 * Screenshots are `<figure>` placeholders until the finished-screen captures land: each names
 * exactly what to capture (`help-content.ts`, `screenshots/README.md`) and shows nothing that
 * could be mistaken for a real tenant screen.
 */
export const HelpView = ({ payload, user }: AdminViewServerProps) => {
  if (!canViewHelp(user as HelpAccessUser | null | undefined)) {
    return (
      <div style={{ margin: '2rem auto', maxWidth: '52rem', padding: '0 1rem' }}>
        <h1 style={{ fontSize: '1.5rem', margin: '0 0 0.5rem' }}>Help</h1>
        <p role="alert" style={{ margin: 0, opacity: 0.8 }}>
          Sign in as a site manager or super admin to read the how-to.
        </p>
      </div>
    )
  }

  const sections = helpSectionsFor(
    payload.config,
    (payload.config.collections ?? []).map((collection) => collection.slug),
  )

  return (
    <div style={{ display: 'grid', gap: '2rem', margin: '2rem auto', maxWidth: '52rem', padding: '0 1rem' }}>
      <header>
        <h1 style={{ fontSize: '1.75rem', margin: '0 0 0.5rem' }}>Help for site managers</h1>
        <p style={{ margin: 0, opacity: 0.8 }}>
          Short guides to the screens in this admin, in the order you will meet them. Pick the tenant at the top
          first — most lists only show that site’s records.
        </p>
        <nav aria-label="How-to contents" style={{ marginTop: '1rem' }}>
          <ul style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem 1.25rem', listStyle: 'none', margin: 0, padding: 0 }}>
            {sections.map((entry) => (
              <li key={entry.id}>
                <a href={`#${entry.id}`}>{entry.title}</a>
              </li>
            ))}
          </ul>
        </nav>
      </header>

      {sections.map((entry) => (
        <section
          aria-labelledby={entry.id}
          id={entry.id}
          key={entry.id}
          style={{
            border: '1px solid var(--theme-elevation-100)',
            borderRadius: '4px',
            padding: '1.25rem',
            scrollMarginTop: '1rem',
          }}
        >
          <h2 id={`${entry.id}-title`} style={{ fontSize: '1.25rem', margin: '0 0 0.25rem' }}>
            {entry.title}
          </h2>
          <p style={{ margin: '0 0 1rem', opacity: 0.8 }}>{entry.intro}</p>

          <ol style={{ display: 'grid', gap: '0.6rem', margin: 0, paddingLeft: '1.4rem' }}>
            {entry.steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>

          {entry.tip ? (
            <p style={{ margin: '1rem 0 0' }}>
              <strong>Tip:</strong> {entry.tip}
            </p>
          ) : null}

          {entry.links.length > 0 ? (
            <p style={{ margin: '1rem 0 0' }}>
              {entry.links.map((link, index) => (
                <span key={link.href}>
                  {index > 0 ? ' · ' : null}
                  <a href={link.href}>{link.label}</a>
                </span>
              ))}
            </p>
          ) : null}

          {entry.screenshot ? (
            <figure style={{ margin: '1rem 0 0' }}>
              <div
                aria-hidden="true"
                style={{
                  border: '1px dashed var(--theme-elevation-200)',
                  borderRadius: '4px',
                  color: 'var(--theme-elevation-500)',
                  fontSize: '0.85rem',
                  padding: '1rem',
                }}
              >
                Screenshot to add: {entry.screenshot.alt}
              </div>
              <figcaption style={{ fontSize: '0.85rem', marginTop: '0.4rem', opacity: 0.7 }}>
                {entry.screenshot.alt} Capture it from a throwaway tenant, never a live site.
              </figcaption>
            </figure>
          ) : null}
        </section>
      ))}
    </div>
  )
}
