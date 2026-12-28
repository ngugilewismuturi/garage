// Sends email with no extra package, in one of two ways:
//  - Online (Render): through a small Google Apps Script in the garage Gmail (deploy/mail-relay.gs),
//    because Render's free plan blocks the email ports. MAIL_RELAY_URL and MAIL_RELAY_KEY.
//  - On the shop computer: straight to Gmail (or another SMTP server). SMTP_USER and SMTP_PASS (an app
//    password); SMTP_HOST and SMTP_PORT default to Gmail (smtp.gmail.com, 465, TLS from the start).
// All of these come from the environment only, never from the database or the code.
import tls from "node:tls";
import net from "node:net";

const relay = () => ({ url: String(process.env.MAIL_RELAY_URL || "").trim(), key: String(process.env.MAIL_RELAY_KEY || "").trim() });
export const viaRelay = () => !!relay().url;

export function mailSettings() {
  return {
    user: String(process.env.SMTP_USER || "").trim(),
    pass: String(process.env.SMTP_PASS || "").replace(/\s+/g, ""), // Gmail shows app passwords in groups of four
    host: process.env.SMTP_HOST || "smtp.gmail.com",
    port: Number(process.env.SMTP_PORT || 465),
    secure: process.env.SMTP_SECURE !== "0",
  };
}
export const mailReady = () => {
  if (viaRelay()) return !!relay().key;
  const s = mailSettings();
  return !!(s.user && s.pass);
};
// What Settings says about email, and why a report was not emailed.
export const mailFrom = () => (viaRelay() ? "the garage Gmail, through its Google script" : mailSettings().user);
export const mailMissing = () => (viaRelay()
  ? "Email is not set up: MAIL_RELAY_KEY is missing."
  : "Email is not set up on this computer: SMTP_USER and SMTP_PASS are missing.");

// One or more addresses typed in Settings, separated by commas, semicolons, spaces or new lines.
export function parseAddresses(text) {
  const all = String(text || "").split(/[\s,;]+/).map((a) => a.trim()).filter(Boolean);
  return { good: all.filter((a) => /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(a)), bad: all.filter((a) => !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(a)) };
}

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const lines76 = (s) => b64(s).replace(/.{1,76}/g, "$&\r\n");
const headerWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);

function buildMessage({ fromName, from, to, subject, html, text, attachments = [] }) {
  const boundary = `garage-${crypto.randomUUID()}`;
  const domain = from.split("@")[1] || "localhost";
  const body = [
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    lines76(text || ""),
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    lines76(html || ""),
    `--${boundary}--`,
  ];
  // Files (the backup) go in an outer multipart/mixed part around the text.
  const mixed = `garage-${crypto.randomUUID()}`;
  const parts = attachments.length ? [
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
    "",
    `--${mixed}`,
    ...body,
    ...attachments.flatMap((a) => [
      `--${mixed}`,
      `Content-Type: ${a.type || "application/octet-stream"}; name="${a.name}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${a.name}"`,
      "",
      a.base64.replace(/.{1,76}/g, "$&\r\n"),
    ]),
    `--${mixed}--`,
  ] : body;
  return [
    `From: "${headerWord(fromName).replace(/"/g, "")}" <${from}>`,
    `To: ${to.join(", ")}`,
    `Subject: ${headerWord(subject)}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    "MIME-Version: 1.0",
    ...parts,
    "",
  ].join("\r\n");
}

// Online: the Google script sends the message from the garage Gmail. Google answers the POST with a
// redirect to the script's reply, which fetch follows; the reply is {"ok": true} when it was sent.
// to "me" means the garage Gmail itself (the backup).
async function sendByRelay({ to, subject, html, text, fromName, attachments = [] }) {
  const r = relay();
  if (!r.key) throw new Error("Email is not set up: MAIL_RELAY_KEY is missing.");
  const rcpt = to === "me" ? "me" : (Array.isArray(to) ? to : parseAddresses(to).good).filter(Boolean).join(", ");
  if (!rcpt) throw new Error("No email address to send to.");
  let res;
  try {
    res = await fetch(r.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: r.key, to: rcpt, subject, html, text, name: fromName, attachments }),
      signal: AbortSignal.timeout(90000),
    });
  } catch (e) {
    throw new Error(`Could not reach the Google email script: ${e.message}`);
  }
  const body = await res.text();
  let answer = null;
  try { answer = JSON.parse(body); } catch {}
  if (answer?.ok) return true;
  if (answer?.error) throw new Error(`The Google email script refused: ${answer.error}.`);
  throw new Error(`The Google email script did not answer as expected (status ${res.status}). Check that it is deployed as a Web app that anyone can open.`);
}

// Sends one message. Resolves when the server accepts it; rejects with a plain-words reason.
export function sendMail({ to, subject, html, text, fromName = "Garage records", attachments = [] }) {
  if (viaRelay()) return sendByRelay({ to, subject, html, text, fromName, attachments });
  const s = mailSettings();
  if (!s.user || !s.pass) return Promise.reject(new Error("Email is not set up: SMTP_USER and SMTP_PASS are missing."));
  const rcpt = to === "me" ? [s.user] : (Array.isArray(to) ? to : parseAddresses(to).good).filter(Boolean);
  if (!rcpt.length) return Promise.reject(new Error("No email address to send to."));
  const message = buildMessage({ fromName, from: s.user, to: rcpt, subject, html, text, attachments });

  return new Promise((resolve, reject) => {
    let buffer = "", waiting = null, done = false;
    const replies = [];
    const socket = s.secure ? tls.connect({ host: s.host, port: s.port, servername: s.host }) : net.connect({ host: s.host, port: s.port });
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.end(); } catch {}
      err ? reject(err) : resolve(true);
    };
    const timer = setTimeout(() => finish(new Error(`No answer from ${s.host} within 40 seconds.`)), 40000);
    socket.on("error", (e) => finish(new Error(`Could not reach ${s.host}: ${e.message}`)));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      // A reply is complete at a line like "250 OK" (a space after the code); "250-..." lines continue it.
      let m;
      while ((m = buffer.match(/^((?:\d{3}-[^\r\n]*\r?\n)*\d{3}(?: [^\r\n]*)?\r?\n)/))) {
        buffer = buffer.slice(m[1].length);
        replies.push(m[1]);
        if (waiting) { const w = waiting; waiting = null; w(replies.shift()); }
      }
    });
    const next = () => new Promise((r) => { if (replies.length) r(replies.shift()); else waiting = r; });
    const expect = async (codes, what) => {
      const reply = await next();
      const code = Number(reply.slice(0, 3));
      if (!codes.includes(code)) {
        const words = reply.replace(/\r?\n/g, " ").trim();
        if (what === "sign-in") throw new Error(`The email server refused the sign-in (${words}). For Gmail, use an app password, which needs 2-Step Verification on the account.`);
        throw new Error(`The email server answered "${words}" at the ${what} step.`);
      }
      return reply;
    };
    const say = (line) => socket.write(`${line}\r\n`);

    (async () => {
      await expect([220], "greeting");
      say("EHLO garage-records");
      await expect([250], "hello");
      say(`AUTH PLAIN ${Buffer.from(`\u0000${s.user}\u0000${s.pass}`, "utf8").toString("base64")}`);
      await expect([235], "sign-in");
      say(`MAIL FROM:<${s.user}>`);
      await expect([250], "sender");
      for (const a of rcpt) { say(`RCPT TO:<${a}>`); await expect([250, 251], `address ${a}`); }
      say("DATA");
      await expect([354], "message start");
      // A line that starts with a dot gets a second dot, so it cannot end the message early.
      socket.write(`${message.replace(/\r\n\./g, "\r\n..")}\r\n.\r\n`);
      await expect([250], "message");
      say("QUIT");
      finish();
    })().catch(finish);
  });
}
