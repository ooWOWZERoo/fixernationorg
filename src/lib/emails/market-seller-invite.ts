// Emails for new Fixer Market sellers. Same look as account-invite.ts.
type Email = { subject: string; html: string; text: string };

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export function build(o: { subject: string; heading: string; greeting: string; paragraphs: string[]; button: string; url: string; footer: string }): Email {
  const text = [o.greeting, ...o.paragraphs, o.url, o.footer, "Fixer Nation Team"].join("\n\n");
  const p = (s: string) => `<p>${escapeHtml(s)}</p>`;
  const url = escapeHtml(o.url);
  const html = `<!DOCTYPE html>
<html>
<body style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:32px 16px;color:#1e293b">
  <div style="background:#1f3a54;padding:20px 24px;border-radius:12px 12px 0 0;margin-bottom:0">
    <p style="color:#fff;font-size:18px;font-weight:800;margin:0">Fixer Nation</p>
  </div>
  <div style="border:1px solid #e2e8f0;border-top:none;border-radius:0 0 12px 12px;padding:28px 24px">
    <h2 style="color:#1f3a54;margin-top:0">${escapeHtml(o.heading)}</h2>
    ${[o.greeting, ...o.paragraphs].map(p).join("\n    ")}
    <p style="margin:28px 0">
      <a href="${url}" style="background:#1f3a54;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px;display:inline-block">
        ${escapeHtml(o.button)}
      </a>
    </p>
    <p style="color:#64748b;font-size:13px;word-break:break-all">Or copy this link: ${url}</p>
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0" />
    <p style="color:#64748b;font-size:13px">${escapeHtml(o.footer)}</p>
  </div>
</body>
</html>`;
  return { subject: o.subject, html, text };
}

export function buildSellerInviteEmail(o: { displayName: string; email: string; url: string; days: number }): Email {
  return build({
    subject: "You're invited to sell on Fixer Market",
    heading: "Set up your shop",
    greeting: "Hi there,",
    paragraphs: [
      `We'd like you to sell on Fixer Market, and we've saved a spot for your shop, ${o.displayName}.`,
      `Use the link below to create your account and pick a password. It works for ${o.days} days, and only for ${o.email}.`,
      "After that, a short checklist shows you what's left to do before you can sell.",
    ],
    button: "Accept the invitation",
    url: o.url,
    footer: "Weren't expecting this? You can ignore it. No account is made unless you accept.",
  });
}

export function buildSellerAddedEmail(o: { name: string | null; displayName: string; url: string }): Email {
  return build({
    subject: "You've been set up as a seller on Fixer Market",
    heading: "Your seller account is ready",
    greeting: `Hi ${(o.name ?? "").trim().split(/\s+/)[0] || "there"},`,
    paragraphs: [
      `We've set you up as a seller on Fixer Market. Your shop is called ${o.displayName}.`,
      "Sign in with your usual Fixer Nation account. You'll find a short checklist with what's left to do before you can sell.",
    ],
    button: "Go to your seller page",
    url: o.url,
    footer: "Weren't expecting this? Contact us through the website and we'll sort it out.",
  });
}
