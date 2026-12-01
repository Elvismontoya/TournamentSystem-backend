// Sending emails (confirm the account, choose a new password). With RESEND_API_KEY they go out
// through Resend (resend.com, an HTTP API: no extra package), from MAIL_FROM. Without it
// (development, tests) they aren't sent: they are printed in the console, links included, and
// kept in `outbox`.

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** The last emails not sent (no provider): to open their links in development and tests. */
export const outbox: Mail[] = [];

/** Whether emails really go out (a provider is set). */
export const mailConfigured = (): boolean => Boolean(process.env.RESEND_API_KEY?.trim());

/** The frontend's address, for the links in the emails. */
export function appUrl(): string {
  const url =
    process.env.APP_URL ?? (process.env.CORS_ORIGINS ?? 'http://localhost:5173').split(',').at(0);
  return (url ?? 'http://localhost:5173').trim().replace(/\/+$/, '');
}

/**
 * Who the emails come from: MAIL_FROM (an address of a domain verified in Resend), or, left
 * empty, Resend's test sender, which only delivers to the Resend account's own email.
 */
function sender(): string {
  const from = process.env.MAIL_FROM?.trim();
  return from === undefined || from === '' ? 'Match Torneos <onboarding@resend.dev>' : from;
}

export async function sendMail(mail: Mail): Promise<void> {
  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) {
    outbox.push(mail);
    if (outbox.length > 50) outbox.shift();
    // The test runner sets NODE_TEST_CONTEXT: no noise there.
    if (process.env.NODE_TEST_CONTEXT === undefined) {
      console.log(
        `\n[correo sin enviar] Para: ${mail.to}\nAsunto: ${mail.subject}\n${mail.text}\n`,
      );
    }
    return;
  }
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: sender(),
      to: [mail.to],
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    }),
  });
  if (!response.ok) {
    throw new Error(
      `El proveedor de correo respondió ${String(response.status)}: ${await response.text()}`,
    );
  }
}

/** Escapes text for the emails' HTML. */
const escape = (text: string) =>
  text.replace(
    /[&<>"]/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char,
  );

/** A short email with one button: its text and HTML versions. */
export function linkMail(
  to: string,
  subject: string,
  lines: string[],
  button: string,
  url: string,
): Mail {
  return {
    to,
    subject,
    text: [...lines, '', `${button}: ${url}`].join('\n'),
    html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#111;line-height:1.5">
${lines.map((line) => `<p>${escape(line)}</p>`).join('\n')}
<p><a href="${escape(url)}" style="display:inline-block;background:#1f2de6;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none;font-weight:bold">${escape(button)}</a></p>
<p style="font-size:12px;color:#666">Si el botón no funciona, copia este enlace: ${escape(url)}</p>
</div>`,
  };
}
