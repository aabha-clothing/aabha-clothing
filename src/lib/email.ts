// Luxury Email Notification Service for AABHA CLOTHING
// Supports Nodemailer SMTP (custom domain, Brevo, Gmail), Resend API, and SendGrid

import nodemailer, { type Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';

export interface SendEmailOptions {
  to: string;
  subject: string;
  html: string;
  from?: string;
}

const globalForMailer = globalThis as unknown as {
  aabhaSmtpTransporter?: Transporter<SMTPTransport.SentMessageInfo>;
  aabhaSmtpKey?: string;
};

/**
 * Escapes HTML special characters to prevent HTML injection in transactional emails.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getSmtpConfig(): {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
} | null {
  const smtpHost = process.env.SMTP_HOST?.trim();
  const smtpUser = process.env.SMTP_USER?.trim();
  const smtpPass = (process.env.SMTP_PASS || process.env.SMTP_PASSWORD)?.trim();

  if (smtpHost && smtpUser && smtpPass) {
    const port = Number(process.env.SMTP_PORT || 587);
    const secure =
      process.env.SMTP_SECURE !== undefined
        ? process.env.SMTP_SECURE === 'true'
        : port === 465;
    return { host: smtpHost, port, secure, user: smtpUser, pass: smtpPass };
  }

  // Optional Gmail App Password shortcut
  const gmailUser = process.env.GMAIL_USER?.trim();
  const gmailPass = process.env.GMAIL_APP_PASSWORD?.trim();
  if (gmailUser && gmailPass) {
    return {
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      user: gmailUser,
      pass: gmailPass,
    };
  }

  return null;
}

function getSmtpTransporter(config: NonNullable<ReturnType<typeof getSmtpConfig>>) {
  const cacheKey = `${config.host}:${config.port}:${config.user}`;
  if (globalForMailer.aabhaSmtpTransporter && globalForMailer.aabhaSmtpKey === cacheKey) {
    return globalForMailer.aabhaSmtpTransporter;
  }

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.user,
      pass: config.pass,
    },
  });

  globalForMailer.aabhaSmtpTransporter = transporter;
  globalForMailer.aabhaSmtpKey = cacheKey;
  return transporter;
}

function resolveSenderAddress(rawFrom?: string): string {
  const candidate =
    rawFrom ||
    process.env.SMTP_FROM ||
    process.env.EMAIL_FROM ||
    process.env.RESEND_FROM ||
    process.env.GMAIL_USER ||
    'info@aabhaclothing.in';

  return candidate.trim();
}

export async function sendEmail({
  to,
  subject,
  html,
  from,
}: SendEmailOptions): Promise<{ success: boolean; error?: string; messageId?: string }> {
  const fromHeader = resolveSenderAddress(from);
  const smtpConfig = getSmtpConfig();

  const rawResendKey = process.env.RESEND_API_KEY?.trim();
  const hasLiveResendKey =
    Boolean(rawResendKey) &&
    rawResendKey !== 're_your_api_key_here' &&
    !rawResendKey!.startsWith('re_test_');

  const sendgridApiKey = process.env.SENDGRID_API_KEY?.trim();

  // Test / Explicit Mock Simulation Mode
  if (process.env.NODE_ENV === 'test' || process.env.TEST_EMAIL_SIMULATE === 'true') {
    console.log(`[EMAIL SIMULATION] Mock delivery to "${to}" (Subject: "${subject}")`);
    return {
      success: true,
      messageId: `sim_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    };
  }

  let lastErrorMsg: string | null = null;

  // 1. Nodemailer SMTP (Custom Domain SMTP, Brevo SMTP, Gmail SMTP, etc.)
  if (smtpConfig) {
    try {
      const transporter = getSmtpTransporter(smtpConfig);
      const formattedFrom = fromHeader.includes('@')
        ? fromHeader.includes('<')
          ? fromHeader
          : `AABHA CLOTHING <${fromHeader}>`
        : `AABHA CLOTHING <${smtpConfig.user}>`;

      const info = await transporter.sendMail({
        from: formattedFrom,
        to,
        subject,
        html,
      });

      console.log(`[SMTP OK] Email dispatched to ${to} (Message ID: ${info.messageId})`);
      return { success: true, messageId: info.messageId };
    } catch (err: any) {
      lastErrorMsg = err?.message || 'SMTP delivery failed';
      console.error(`[SMTP Error] Failed sending email to ${to}:`, lastErrorMsg);
    }
  }

  // 2. Resend REST API
  if (hasLiveResendKey && rawResendKey) {
    try {
      let resendFrom = fromHeader;
      const match = resendFrom.match(/<([^>]+)>/);
      if (match && match[1]) {
        resendFrom = match[1].trim();
      } else {
        resendFrom = resendFrom.replace(/[<>]/g, '').trim();
      }
      if (resendFrom.includes('onboarding@resend.dev')) {
        resendFrom = 'info@aabhaclothing.in';
      }

      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${rawResendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: resendFrom,
          to: [to],
          subject,
          html,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (res.ok && data.id) {
        console.log(`[Resend OK] Email dispatched to ${to} (Message ID: ${data.id})`);
        return { success: true, messageId: data.id };
      }

      lastErrorMsg = data.message || `Resend HTTP error ${res.status}`;
      console.error(`[Resend Error] Failed sending email to ${to}: Status ${res.status} — ${lastErrorMsg}`);

      if (
        res.status === 403 ||
        lastErrorMsg.includes('testing emails to your own email address') ||
        lastErrorMsg.includes('verify a domain')
      ) {
        console.error(
          `[RESEND DOMAIN VERIFICATION NEEDED] Customer recipient "${to}" was blocked by Resend because the sender domain is not verified.`
        );
      }
    } catch (err: any) {
      console.error('Email sending exception via Resend:', err);
      lastErrorMsg = err.message || 'Network exception reaching Resend';
    }
  }

  // 3. SendGrid REST API fallback (if configured)
  if (sendgridApiKey) {
    try {
      const bareEmail = fromHeader.replace(/.*<([^>]+)>.*/, '$1').trim();
      const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sendgridApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: to }] }],
          from: { email: bareEmail },
          subject,
          content: [{ type: 'text/html', value: html }],
        }),
      });

      if (res.ok || res.status === 202) {
        console.log(`[SendGrid OK] Fallback email dispatched to ${to}`);
        return { success: true, messageId: `sg_${Date.now()}` };
      }
      const sgErr = `SendGrid error status: ${res.status}`;
      console.error(`[SendGrid Error] Failed sending fallback email to ${to}:`, sgErr);
      return { success: false, error: sgErr };
    } catch (err: any) {
      console.error('Email sending error via SendGrid:', err);
      return { success: false, error: err.message };
    }
  }

  if (lastErrorMsg) {
    return { success: false, error: lastErrorMsg };
  }

  // Fallback: No active mail provider configured
  console.log(`[EMAIL NOTICE] No active mail provider configured. Simulated email to: ${to} | Subject: "${subject}"`);
  return {
    success: true,
    messageId: `sim_${Date.now()}`,
  };
}

// -----------------------------------------------------------------------------
// Luxury Email HTML Templates
// -----------------------------------------------------------------------------

export function generateOrderConfirmationHtml(order: {
  orderNumber: string;
  customerName: string;
  phone: string;
  email?: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  items: any;
  total: number;
}): string {
  const rawItems = Array.isArray(order.items)
    ? order.items
    : typeof order.items === 'string'
    ? (() => {
        try {
          return JSON.parse(order.items);
        } catch {
          return [];
        }
      })()
    : [];

  const itemsHtml = (Array.isArray(rawItems) ? rawItems : [])
    .map((item: any) => {
      const itemName = escapeHtml(item?.name || item?.product?.name || 'Handcrafted Silhouette');
      const itemSize = escapeHtml(item?.size || 'Free Size');
      const itemQty = Math.max(1, Number(item?.quantity) || 1);
      const itemPrice = Number(item?.price || item?.product?.price) || 0;
      return `
      <tr style="border-bottom: 1px solid #ECE6DD;">
        <td style="padding: 12px 0; font-family: 'Plus Jakarta Sans', Arial, sans-serif; font-size: 13px; color: #1E1B18;">
          <strong>${itemName}</strong><br>
          <span style="font-size: 11px; color: #7C736A;">Size: ${itemSize} · Qty: ${itemQty}</span>
        </td>
        <td style="padding: 12px 0; text-align: right; font-family: 'JetBrains Mono', Courier, monospace; font-size: 13px; color: #1E1B18;">
          ₹${(itemPrice * itemQty).toLocaleString('en-IN')}
        </td>
      </tr>`;
    })
    .join('');

  const safeOrderNumber = escapeHtml(order.orderNumber);
  const safeCustomerName = escapeHtml(order.customerName);
  const safeAddress = escapeHtml(order.address);
  const safeCity = escapeHtml(order.city);
  const safeState = escapeHtml(order.state);
  const safePincode = escapeHtml(order.pincode);
  const safePhone = escapeHtml(order.phone);
  const safeTotal = Number(order.total || 0).toLocaleString('en-IN');

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>AABHA CLOTHING — Order Confirmed</title>
</head>
<body style="margin: 0; padding: 0; background-color: #FAF8F5; font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, Arial, sans-serif; color: #1E1B18;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #FAF8F5; padding: 40px 15px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #FFFFFF; border: 1px solid #ECE6DD; max-width: 600px; width: 100%;">
          <tr>
            <td style="padding: 35px 40px; background-color: #1E1B18; text-align: center;">
              <h1 style="margin: 0; font-family: Georgia, serif; font-size: 26px; letter-spacing: 4px; color: #FAF8F5; text-transform: uppercase;">
                AABHA
              </h1>
              <p style="margin: 4px 0 0; font-size: 9px; letter-spacing: 3px; color: #D5CCC0; text-transform: uppercase;">
                Haute Atelier · Handcrafted Indian Luxury
              </p>
            </td>
          </tr>

          <tr>
            <td style="padding: 35px 40px;">
              <span style="display: inline-block; padding: 3px 8px; background-color: #E8F5E9; color: #2E7D32; font-size: 10px; font-weight: 600; letter-spacing: 1.5px; text-transform: uppercase; border: 1px solid #C8E6C9;">
                Order Confirmed · Cash on Delivery
              </span>
              
              <h2 style="font-family: Georgia, serif; font-size: 24px; color: #1E1B18; margin: 16px 0 8px; font-weight: normal;">
                Namaste ${safeCustomerName},
              </h2>
              
              <p style="font-size: 13px; line-height: 1.6; color: #5C544D; margin: 0 0 24px;">
                Thank you for selecting AABHA CLOTHING. Your artisanal order <strong>#${safeOrderNumber}</strong> has been received by our atelier. Our master tailors are inspecting and steam-finishing your handwoven garments.
              </p>

              <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom: 20px;">
                <thead>
                  <tr style="border-bottom: 2px solid #1E1B18;">
                    <th style="padding: 8px 0; text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #7C736A;">Garment</th>
                    <th style="padding: 8px 0; text-align: right; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #7C736A;">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  ${itemsHtml}
                </tbody>
                <tfoot>
                  <tr>
                    <td style="padding: 16px 0 4px; font-size: 13px; font-weight: bold; color: #1E1B18;">Doorstep COD Collect Amount:</td>
                    <td style="padding: 16px 0 4px; text-align: right; font-family: 'JetBrains Mono', Courier, monospace; font-size: 16px; font-weight: bold; color: #1E1B18;">
                      ₹${safeTotal}
                    </td>
                  </tr>
                </tfoot>
              </table>

              <div style="background-color: #FAF8F5; border: 1px solid #ECE6DD; padding: 18px 20px; margin-bottom: 25px;">
                <p style="margin: 0 0 4px; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #7C736A; font-weight: bold;">
                  Doorstep Delivery Destination:
                </p>
                <p style="margin: 0; font-size: 13px; color: #1E1B18; line-height: 1.5;">
                  ${safeAddress}, ${safeCity}, ${safeState} — <strong>${safePincode}</strong><br>
                  Contact: ${safePhone}
                </p>
              </div>

              <p style="font-size: 12px; line-height: 1.5; color: #7C736A; margin: 0;">
                ✓ Complimentary insured express delivery<br>
                ✓ Packaged in breathable, reusable handloom muslin garment bag<br>
                ✓ Pay cash or scan UPI upon doorstep handover
              </p>
            </td>
          </tr>

          <tr>
            <td style="padding: 25px 40px; background-color: #FAF8F5; border-top: 1px solid #ECE6DD; text-align: center;">
              <p style="margin: 0 0 6px; font-size: 12px; color: #7C736A;">
                Questions about your bespoke order? Contact our Client Care Atelier via WhatsApp or phone at +${(process.env.NEXT_PUBLIC_STORE_WHATSAPP || '919876543210').replace(/[^0-9]/g, '')}.
              </p>
              <p style="margin: 0; font-size: 10px; color: #9E948A; text-transform: uppercase; letter-spacing: 1.5px;">
                © 2026 AABHA CLOTHING · Made in India
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function generateDispatchNoticeHtml(order: {
  orderNumber: string;
  customerName: string;
  phone: string;
  city: string;
  total: number;
  riderNavUrl?: string;
}): string {
  const safeOrderNumber = escapeHtml(order.orderNumber);
  const safeCustomerName = escapeHtml(order.customerName);
  const safeCity = escapeHtml(order.city);
  const safeTotal = Number(order.total || 0).toLocaleString('en-IN');

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>AABHA CLOTHING — Order Dispatched</title>
</head>
<body style="margin: 0; padding: 0; background-color: #FAF8F5; font-family: 'Plus Jakarta Sans', Arial, sans-serif; color: #1E1B18;">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding: 40px 15px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #FFFFFF; border: 1px solid #ECE6DD; max-width: 600px; width: 100%;">
          <tr>
            <td style="padding: 30px 40px; background-color: #1E1B18; text-align: center;">
              <h1 style="margin: 0; font-family: Georgia, serif; font-size: 24px; letter-spacing: 4px; color: #FAF8F5;">AABHA</h1>
              <p style="margin: 4px 0 0; font-size: 9px; letter-spacing: 2px; color: #D5CCC0; text-transform: uppercase;">Courier Dispatch Notification</p>
            </td>
          </tr>
          <tr>
            <td style="padding: 35px 40px;">
              <span style="display: inline-block; padding: 3px 8px; background-color: #E3F2FD; color: #1565C0; font-size: 10px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase;">
                Out for Delivery
              </span>
              <h2 style="font-family: Georgia, serif; font-size: 22px; color: #1E1B18; margin: 14px 0 8px;">
                Your Order #${safeOrderNumber} is on the way!
              </h2>
              <p style="font-size: 13px; line-height: 1.6; color: #5C544D; margin: 0 0 20px;">
                Namaste ${safeCustomerName}, your handcrafted garments have cleared quality inspection and have been handed to express courier dispatch for delivery to ${safeCity}.
              </p>
              <div style="background-color: #FAF8F5; border: 1px solid #ECE6DD; padding: 15px 18px; margin-bottom: 20px;">
                <p style="margin: 0; font-size: 13px; color: #1E1B18;">
                  <strong>Doorstep COD Collect Amount:</strong> ₹${safeTotal}<br>
                  <span style="font-size: 12px; color: #7C736A;">Cash or UPI accepted at doorstep.</span>
                </p>
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function generatePasswordResetHtml(params: {
  name?: string;
  code: string;
}): string {
  const safeName = escapeHtml(params.name || 'Patron');
  const safeCode = escapeHtml(params.code);

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>AABHA CLOTHING — Password Reset Code</title>
</head>
<body style="margin: 0; padding: 0; background-color: #FAF8F5; font-family: 'Plus Jakarta Sans', Arial, sans-serif; color: #1E1B18;">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding: 40px 15px;">
    <tr>
      <td align="center">
        <table width="560" cellpadding="0" cellspacing="0" style="background-color: #FFFFFF; border: 1px solid #ECE6DD; max-width: 560px; width: 100%;">
          <tr>
            <td style="padding: 28px 36px; background-color: #1E1B18; text-align: center;">
              <h1 style="margin: 0; font-family: Georgia, serif; font-size: 24px; letter-spacing: 4px; color: #FAF8F5;">AABHA</h1>
            </td>
          </tr>
          <tr>
            <td style="padding: 32px 36px;">
              <h2 style="font-family: Georgia, serif; font-size: 20px; color: #1E1B18; margin: 0 0 10px;">
                Namaste ${safeName},
              </h2>
              <p style="font-size: 13px; line-height: 1.6; color: #5C544D; margin: 0 0 20px;">
                Use the 6-digit verification code below to reset your AABHA CLOTHING account password. This code expires in 15 minutes.
              </p>
              <div style="background-color: #FAF8F5; border: 1px solid #ECE6DD; padding: 18px; text-align: center; margin-bottom: 20px;">
                <span style="font-family: 'JetBrains Mono', Courier, monospace; font-size: 28px; font-weight: bold; letter-spacing: 6px; color: #1E1B18;">
                  ${safeCode}
                </span>
              </div>
              <p style="font-size: 12px; color: #7C736A; margin: 0;">
                If you did not request a password reset, you can safely ignore this email.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
