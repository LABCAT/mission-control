import type { RedirectConfig } from '@labcat2020/payload-email-cloudflare'

type EmailEnv = { ENVIRONMENT?: string; EMAIL_REDIRECT_TO?: string }

/**
 * mission-control: email safety (PJ-94). Redirect is ON unless the environment is explicitly
 * `production`. Falls back to `process.env` outside Workers (Node CLI, tests, `pnpm dev`).
 */
export const emailRedirect = (workerEnv?: EmailEnv): RedirectConfig | undefined => {
  const proc: EmailEnv = typeof process !== 'undefined' ? (process.env as EmailEnv) : {}
  const environment = (workerEnv?.ENVIRONMENT ?? proc.ENVIRONMENT)?.trim().toLowerCase()
  if (environment === 'production') return undefined
  return { to: workerEnv?.EMAIL_REDIRECT_TO ?? proc.EMAIL_REDIRECT_TO, label: environment || 'non-production' }
}

type CaptureEnv = EmailEnv & { E2E_MAIL_CAPTURE_URL?: string }

/**
 * mission-control: PJ-71 e2e mail capture (founder-approved, test only). `E2E_MAIL_CAPTURE_URL`
 * sends every message to a local capture server (Resend's JSON shape) instead of Cloudflare.
 * Ignored when ENVIRONMENT is `production`, so a stray variable can never reroute real mail.
 * Redirect-all (above) still runs first, so only the redirect inbox is ever captured.
 */
export const emailCapture = (
  workerEnv?: CaptureEnv,
): { provider?: 'resend'; resend?: { apiKey: string; endpoint: string } } => {
  const proc: CaptureEnv = typeof process !== 'undefined' ? (process.env as CaptureEnv) : {}
  const environment = (workerEnv?.ENVIRONMENT ?? proc.ENVIRONMENT)?.trim().toLowerCase()
  const endpoint = (workerEnv?.E2E_MAIL_CAPTURE_URL ?? proc.E2E_MAIL_CAPTURE_URL)?.trim()
  if (environment === 'production' || !endpoint) return {}
  return { provider: 'resend', resend: { apiKey: 'e2e-capture', endpoint } }
}
