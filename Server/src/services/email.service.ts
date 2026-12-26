import nodemailer, { Transporter } from 'nodemailer'
import { env, isDeployedEnvironment, isEmailConfigured } from '../config/env'
import { logger } from '../config/logger'

let transporter: Transporter | null = null

function getTransporter(): Transporter | null {
  if (!isEmailConfigured) return null
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      requireTLS: isDeployedEnvironment && env.SMTP_PORT !== 465,
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    })
  }
  return transporter
}

interface SendEmailInput {
  to: string
  subject: string
  html: string
  text?: string
}

export function escapeEmailHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      (
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;',
        }) as Record<string, string>
      )[character] ?? character
  )
}

export function buildPasswordResetUrl(clientUrl: string, resetToken: string): string {
  return `${clientUrl.replace(/\/$/, '')}/auth/reset/${encodeURIComponent(resetToken)}`
}

// Replaces the old dead SendGrid stub (hardcoded to test@example.com, never actually imported).
// Falls back to logging the email in development/when SMTP isn't configured, instead of failing.
export async function sendEmail({ to, subject, html, text }: SendEmailInput): Promise<void> {
  const client = getTransporter()

  if (!client) {
    logger.info({ to, subject }, 'Email service not configured — logging email instead of sending')
    return
  }

  await client.sendMail({ from: env.EMAIL_FROM, to, subject, html, text })
}

export async function sendPasswordResetEmail(to: string, resetToken: string): Promise<void> {
  const resetUrl = buildPasswordResetUrl(env.CLIENT_URL, resetToken)
  await sendEmail({
    to,
    subject: 'Reset your Cognexa password',
    html: `<p>Click the link below to reset your password. This link expires in 15 minutes.</p><p><a href="${resetUrl}">${resetUrl}</a></p>`,
  })
}

export async function sendWelcomeEmail(to: string, name: string): Promise<void> {
  await sendEmail({
    to,
    subject: 'Welcome to Cognexa',
    html: `<p>Hi ${escapeEmailHtml(name)}, welcome to Cognexa.</p><p>Connecting Knowledge, Empowering Minds.</p>`,
  })
}
