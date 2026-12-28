// Garage records system: sends the system's emails (reports and the nightly backup) from the
// garage Gmail. Render's free plan cannot send email itself, so the program hands each message to this
// small Google script. Set it up once, signed in with the garage Gmail (HOSTING.md, step 6):
//   script.google.com → New project → paste this file → Project Settings → Script properties →
//   Add property KEY = the same long random text as MAIL_RELAY_KEY on Render →
//   Deploy → New deployment → Web app, Execute as: Me, Who has access: Anyone →
//   copy the Web app URL into MAIL_RELAY_URL on Render.
// Without the key nobody else can send through it.

function doPost(e) {
  var key = PropertiesService.getScriptProperties().getProperty('KEY');
  var m;
  try { m = JSON.parse(e.postData.contents); } catch (err) { return reply({ ok: false, error: 'not JSON' }); }
  if (!key || m.key !== key) return reply({ ok: false, error: 'bad key' });
  // "me" is the garage Gmail itself: the nightly backup goes there.
  var to = m.to === 'me' ? Session.getEffectiveUser().getEmail() : m.to;
  var files = (m.attachments || []).map(function (a) {
    return Utilities.newBlob(Utilities.base64Decode(a.base64), a.type, a.name);
  });
  try {
    MailApp.sendEmail({ to: to, subject: m.subject, body: m.text || '', htmlBody: m.html || '',
      name: m.name || 'Garage records', attachments: files });
  } catch (err) {
    return reply({ ok: false, error: String((err && err.message) || err) });
  }
  return reply({ ok: true });
}

// Opening the Web app address in a browser shows {"ready":true} when the script is deployed.
function doGet() {
  return reply({ ready: true });
}

function reply(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
