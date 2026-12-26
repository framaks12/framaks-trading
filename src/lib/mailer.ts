import nodemailer from "nodemailer";

function getTransporter() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    return null;
  }
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === "true",
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
}

export async function sendMail(params: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}): Promise<{ delivered: boolean; mode: "smtp" | "log" }> {
  const transporter = getTransporter();
  const from =
    process.env.SMTP_FROM || "Framaks Trading <noreply@trading.framaks.online>";

  if (!transporter) {
    console.info(
      `[Mailer:fallback] To=${params.to} | Subject="${params.subject}" | Text="${params.text.slice(0, 160)}"`
    );
    return { delivered: false, mode: "log" };
  }

  await transporter.sendMail({
    from,
    to: params.to,
    subject: params.subject,
    text: params.text,
    html: params.html || `<p>${params.text}</p>`,
  });
  return { delivered: true, mode: "smtp" };
}

export async function sendVerificationEmail(email: string, verifyUrl: string) {
  return sendMail({
    to: email,
    subject: "Verify your Framaks Trading email address",
    text: `Welcome to Framaks Trading (trading.framaks.online). Verify your email by opening: ${verifyUrl}`,
    html: `<div style="font-family:Inter,sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#0a0d12;color:#e2e8f0;border-radius:12px;">
      <h2 style="margin:0 0 12px;color:#38bdf8;">Framaks Trading</h2>
      <p>Please verify your email address to complete account setup on Framaks Trading.</p>
      <p style="margin:24px 0;"><a href="${verifyUrl}" style="background:#0ea5e9;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600;">Verify Email Address</a></p>
      <p style="font-size:12px;color:#94a3b8;">If you did not create an account, you may ignore this email.</p>
    </div>`,
  });
}

export async function sendPasswordResetEmail(email: string, resetUrl: string) {
  return sendMail({
    to: email,
    subject: "Reset your Framaks Trading password",
    text: `Reset your Framaks Trading password within 1 hour using: ${resetUrl}`,
    html: `<div style="font-family:Inter,sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#0a0d12;color:#e2e8f0;border-radius:12px;">
      <h2 style="margin:0 0 12px;color:#38bdf8;">Framaks Trading Security</h2>
      <p>A password reset was requested for your account. This link expires in 60 minutes.</p>
      <p style="margin:24px 0;"><a href="${resetUrl}" style="background:#0ea5e9;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600;">Reset Password</a></p>
      <p style="font-size:12px;color:#94a3b8;">If you did not request this reset, secure your account immediately.</p>
    </div>`,
  });
}

export async function sendNotificationEmail(
  email: string,
  title: string,
  message: string
) {
  return sendMail({
    to: email,
    subject: `[Framaks Trading] ${title}`,
    text: `${title}\n\n${message}\n\n— Framaks Trading (trading.framaks.online)`,
  });
}
