/**
 * Playback Theatre — registration + donation backend (Google Apps Script).
 *
 * Free: runs on Google's infrastructure under your Google account.
 *   - Registrations are stored in the Google Sheet this script is bound to.
 *   - A confirmation email (with a calendar invite) is sent to every registrant
 *     from your Gmail account. Quota: ~100 recipients/day on a free Gmail
 *     account, 1,500/day on Google Workspace.
 *   - Donations: creates a Flitt hosted-checkout URL (needs a signature made
 *     with your secret key, which therefore must never live in the website).
 *
 * Setup: see apps-script/README.md.
 *
 * Endpoints (all POST to the web app /exec URL, form-encoded):
 *   action=register  name, email, phone, seats, lang, date (YYYY-MM-DD), website (honeypot), elapsed
 *   action=donate    amount (GEL, whole number), lang, email (optional)
 * Every response is JSON: { ok: true, ... } or { ok: false, error: "<code>" }.
 */

// ---------------------------------------------------------------------------
// Configuration — edit these values
// ---------------------------------------------------------------------------

var CONFIG = {
  sheetName: "Registrations",

  // Shown as the sender name; replies go to replyTo.
  senderName: "Playback Theatre / ფლეიბექ თეატრი",
  replyTo: "info@playbacktheatre.ge",

  // Performance defaults (Tbilisi time, UTC+4).
  startTime: "20:00",
  durationMinutes: 90,

  // Seats per performance. 0 = unlimited.
  maxSeatsPerPerformance: 0,
  // Max seats one registration may reserve.
  maxSeatsPerRegistration: 4,

  // Send a copy of each registration to the organizers (counts against the
  // daily email quota). Empty string = off; the Sheet is the source of truth.
  notifyEmail: "",

  siteUrl: "https://playbacktheatre.ge",

  venue: {
    ka: "ხორავას N14, თბილისი",
    en: "Khorava 14, Tbilisi",
    mapUrl: "https://maps.google.com/?q=Khorava+St+14,+Tbilisi",
  },

  donation: {
    currency: "GEL",
    minAmount: 1,
    maxAmount: 10000,
    // Where Flitt sends the payer's browser after payment. Leave empty to show
    // Flitt's own result page. Must accept a POST if Flitt posts to it.
    responseUrl: "",
  },
};

// Script Properties (Project Settings → Script Properties), never commit these:
//   FLITT_MERCHANT_ID   e.g. 1549901 (Flitt test merchant)
//   FLITT_SECRET_KEY    e.g. test    (Flitt test key — replace with yours for live)

var HEADERS = [
  "Registered at",
  "Performance date",
  "Name",
  "Email",
  "Phone",
  "Seats",
  "Language",
  "Email status",
];

// ---------------------------------------------------------------------------
// HTTP entry points
// ---------------------------------------------------------------------------

function doGet() {
  return json_({ ok: true, service: "playback-theatre" });
}

function doPost(e) {
  var p = (e && e.parameter) || {};
  try {
    if (p.action === "register") return json_(register_(p));
    if (p.action === "donate") return json_(donate_(p));
    return json_({ ok: false, error: "unknown_action" });
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    return json_({ ok: false, error: "server_error" });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

function register_(p) {
  // Spam traps: hidden field filled in, or submitted inhumanly fast.
  // Pretend success so bots learn nothing.
  if (str_(p.website) !== "" || Number(p.elapsed || 0) < 1500) {
    return { ok: true };
  }

  var lang = p.lang === "en" ? "en" : "ka";
  var name = str_(p.name).slice(0, 100);
  var email = str_(p.email).toLowerCase().slice(0, 254);
  var phone = str_(p.phone).slice(0, 30);
  var seats = parseInt(p.seats, 10) || 1;
  var date = str_(p.date);

  if (name.length < 2) return { ok: false, error: "invalid_name" };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return { ok: false, error: "invalid_email" };
  }
  if (seats < 1 || seats > CONFIG.maxSeatsPerRegistration) {
    return { ok: false, error: "invalid_seats" };
  }
  if (!isValidPerformanceDate_(date)) {
    return { ok: false, error: "invalid_date" };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var sheet, row;
  try {
    sheet = getSheet_();
    var rows = sheet.getDataRange().getValues().slice(1);
    var taken = 0;
    for (var i = 0; i < rows.length; i++) {
      if (dateKey_(rows[i][1]) !== date) continue;
      if (String(rows[i][3]).toLowerCase() === email) {
        // Already registered: don't add a row or send another email.
        return { ok: true, duplicate: true };
      }
      taken += Number(rows[i][5]) || 0;
    }
    if (
      CONFIG.maxSeatsPerPerformance > 0 &&
      taken + seats > CONFIG.maxSeatsPerPerformance
    ) {
      return { ok: false, error: "full" };
    }
    // Leading apostrophe keeps Sheets from treating values as formulas/numbers.
    sheet.appendRow([
      new Date(),
      "'" + date,
      "'" + name,
      email,
      phone ? "'" + phone : "",
      seats,
      lang,
      "pending",
    ]);
    row = sheet.getLastRow();
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }

  var reg = { name: name, email: email, phone: phone, seats: seats, date: date, lang: lang };
  var status = "sent";
  try {
    sendConfirmation_(reg);
  } catch (err) {
    // Typically: daily quota exhausted. The registration itself still counts.
    console.error("confirmation email failed: " + err);
    status = "failed: " + String(err).slice(0, 200);
  }
  sheet.getRange(row, 8).setValue(status);

  if (CONFIG.notifyEmail) {
    try {
      MailApp.sendEmail(
        CONFIG.notifyEmail,
        "New registration: " + name + " (" + seats + ") — " + date,
        [name, email, phone, "seats: " + seats, "lang: " + lang].join("\n"),
      );
    } catch (err) {
      console.error("notify email failed: " + err);
    }
  }

  return { ok: true, emailSent: status === "sent" };
}

function getSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(CONFIG.sheetName);
  if (!sheet) sheet = ss.insertSheet(CONFIG.sheetName);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight("bold");
  }
  return sheet;
}

/** Normalises a cell (string or Date) to YYYY-MM-DD. */
function dateKey_(v) {
  if (v instanceof Date) {
    return Utilities.formatDate(v, "Asia/Tbilisi", "yyyy-MM-dd");
  }
  return String(v).replace(/^'/, "").slice(0, 10);
}

/** YYYY-MM-DD, not in the past (Tbilisi time) and at most ~4 months ahead. */
function isValidPerformanceDate_(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  var d = new Date(date + "T23:59:59+04:00");
  if (isNaN(d.getTime())) return false;
  var now = Date.now();
  return d.getTime() >= now && d.getTime() <= now + 125 * 24 * 3600 * 1000;
}

// ---------------------------------------------------------------------------
// Confirmation email
// ---------------------------------------------------------------------------

var MONTHS = {
  ka: ["იანვარი", "თებერვალი", "მარტი", "აპრილი", "მაისი", "ივნისი", "ივლისი",
    "აგვისტო", "სექტემბერი", "ოქტომბერი", "ნოემბერი", "დეკემბერი"],
  en: ["January", "February", "March", "April", "May", "June", "July",
    "August", "September", "October", "November", "December"],
};

var TEXT = {
  ka: {
    subject: "რეგისტრაცია დადასტურებულია — ფლეიბექ თეატრი, {date}",
    greeting: "გამარჯობა, {name}!",
    intro: "მადლობა რეგისტრაციისთვის. თქვენი ადგილი დაჯავშნილია — გელოდებით!",
    when: "როდის",
    where: "სად",
    seats: "ადგილები",
    map: "რუკაზე ნახვა",
    calendar: "კალენდარში დამატება",
    donation:
      "დასწრება თავისუფალია, მოქმედებს დონაციის პრინციპი. დონაცია მადლიერებაა და არა ფასი.",
    cancel:
      "თუ ვერ ახერხებთ მოსვლას, გთხოვთ, უპასუხეთ ამ წერილს — ადგილს სხვას დავუთმობთ.",
    signature: "ქართული ფლეიბექ თეატრის ცენტრი",
    eventTitle: "ფლეიბექ თეატრი",
  },
  en: {
    subject: "Registration confirmed — Playback Theatre, {date}",
    greeting: "Hello {name},",
    intro: "Thank you for registering. Your seat is reserved — we look forward to seeing you!",
    when: "When",
    where: "Where",
    seats: "Seats",
    map: "View on map",
    calendar: "Add to Google Calendar",
    donation:
      "Admission is free and donation-based. A donation is an expression of gratitude, not a price.",
    cancel:
      "If you can't make it, please reply to this email so we can offer your seat to someone else.",
    signature: "Georgian Playback Theatre Center",
    eventTitle: "Playback Theatre",
  },
};

function sendConfirmation_(reg) {
  var t = TEXT[reg.lang];
  var parts = reg.date.split("-").map(Number);
  var dateLabel =
    reg.lang === "en"
      ? MONTHS.en[parts[1] - 1] + " " + parts[2] + ", " + parts[0]
      : parts[2] + " " + MONTHS.ka[parts[1] - 1] + ", " + parts[0];
  var whenLabel = dateLabel + ", " + CONFIG.startTime;
  var venue = CONFIG.venue[reg.lang];

  var start = new Date(reg.date + "T" + CONFIG.startTime + ":00+04:00");
  var end = new Date(start.getTime() + CONFIG.durationMinutes * 60000);
  var calUrl =
    "https://calendar.google.com/calendar/render?action=TEMPLATE" +
    "&text=" + encodeURIComponent(t.eventTitle) +
    "&dates=" + icsTime_(start) + "/" + icsTime_(end) +
    "&location=" + encodeURIComponent(venue) +
    "&details=" + encodeURIComponent(CONFIG.siteUrl);

  var subject = t.subject.replace("{date}", dateLabel);
  var greeting = t.greeting.replace("{name}", reg.name);

  var plain = [
    greeting, "", t.intro, "",
    t.when + ": " + whenLabel,
    t.where + ": " + venue + " (" + CONFIG.venue.mapUrl + ")",
    t.seats + ": " + reg.seats, "",
    t.donation, "", t.cancel, "", "— " + t.signature, CONFIG.siteUrl,
  ].join("\n");

  var gold = "#c49a6c";
  var html =
    '<div style="background:#0a0805;padding:32px 16px;font-family:Arial,sans-serif;">' +
    '<div style="max-width:560px;margin:0 auto;background:#14100b;border:1px solid #3a2e20;border-radius:12px;padding:32px;color:#e8dfd0;">' +
    '<p style="font-size:20px;color:' + gold + ';margin:0 0 16px;">' + esc_(greeting) + "</p>" +
    '<p style="font-size:16px;line-height:1.6;margin:0 0 24px;">' + esc_(t.intro) + "</p>" +
    '<table style="font-size:16px;line-height:1.6;border-collapse:collapse;margin:0 0 24px;">' +
    row_(t.when, esc_(whenLabel), gold) +
    row_(t.where, esc_(venue) + ' — <a style="color:' + gold + ';" href="' + CONFIG.venue.mapUrl + '">' + esc_(t.map) + "</a>", gold) +
    row_(t.seats, String(reg.seats), gold) +
    "</table>" +
    '<p style="margin:0 0 24px;"><a href="' + calUrl + '" style="display:inline-block;border:2px solid ' + gold + ';color:' + gold + ';padding:10px 24px;text-decoration:none;">' + esc_(t.calendar) + "</a></p>" +
    '<p style="font-size:14px;line-height:1.6;color:#b9ae9c;margin:0 0 12px;">' + esc_(t.donation) + "</p>" +
    '<p style="font-size:14px;line-height:1.6;color:#b9ae9c;margin:0 0 24px;">' + esc_(t.cancel) + "</p>" +
    '<p style="font-size:14px;margin:0;">— ' + esc_(t.signature) + '<br><a style="color:' + gold + ';" href="' + CONFIG.siteUrl + '">' + CONFIG.siteUrl.replace("https://", "") + "</a></p>" +
    "</div></div>";

  var ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Playback Theatre//Registration//EN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    "UID:" + reg.date + "-" + Utilities.getUuid() + "@playbacktheatre.ge",
    "DTSTAMP:" + icsTime_(new Date()),
    "DTSTART:" + icsTime_(start),
    "DTEND:" + icsTime_(end),
    "SUMMARY:" + icsEsc_(t.eventTitle),
    "LOCATION:" + icsEsc_(venue),
    "URL:" + CONFIG.siteUrl,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  MailApp.sendEmail({
    to: reg.email,
    subject: subject,
    body: plain,
    htmlBody: html,
    name: CONFIG.senderName,
    replyTo: CONFIG.replyTo,
    attachments: [Utilities.newBlob(ics, "text/calendar", "playback-theatre.ics")],
  });
}

function row_(label, valueHtml, gold) {
  return (
    '<tr><td style="color:' + gold + ';font-weight:bold;padding:4px 16px 4px 0;vertical-align:top;">' +
    esc_(label) + '</td><td style="padding:4px 0;">' + valueHtml + "</td></tr>"
  );
}

function icsTime_(d) {
  return Utilities.formatDate(d, "UTC", "yyyyMMdd'T'HHmmss'Z'");
}

function icsEsc_(s) {
  return String(s).replace(/([\\,;])/g, "\\$1");
}

// ---------------------------------------------------------------------------
// Donations (Flitt hosted checkout)
// ---------------------------------------------------------------------------

function donate_(p) {
  var props = PropertiesService.getScriptProperties();
  var merchantId = props.getProperty("FLITT_MERCHANT_ID");
  var secret = props.getProperty("FLITT_SECRET_KEY");
  if (!merchantId || !secret) return { ok: false, error: "donations_not_configured" };

  var amount = parseInt(p.amount, 10);
  var d = CONFIG.donation;
  if (!(amount >= d.minAmount && amount <= d.maxAmount)) {
    return { ok: false, error: "invalid_amount" };
  }
  var lang = p.lang === "en" ? "en" : "ka";
  var email = str_(p.email).toLowerCase().slice(0, 254);

  var req = {
    merchant_id: Number(merchantId),
    order_id: "donation-" + Date.now() + "-" + Utilities.getUuid().slice(0, 8),
    order_desc: lang === "en" ? "Donation — Playback Theatre" : "დონაცია — ფლეიბექ თეატრი",
    amount: amount * 100, // minor units (tetri)
    currency: d.currency,
    lang: lang,
  };
  if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) req.sender_email = email;
  if (d.responseUrl) req.response_url = d.responseUrl;
  req.signature = flittSignature(secret, req);

  var res = UrlFetchApp.fetch("https://pay.flitt.com/api/checkout/url", {
    method: "post",
    contentType: "application/json; charset=utf-8",
    payload: JSON.stringify({ request: req }),
    muteHttpExceptions: true,
  });
  var body = JSON.parse(res.getContentText() || "{}").response || {};
  if (body.response_status === "success" && body.checkout_url) {
    return { ok: true, checkoutUrl: body.checkout_url };
  }
  console.error("Flitt error: " + res.getContentText());
  return { ok: false, error: "payment_provider_error" };
}

/**
 * Flitt signature: sha1(secret | values sorted by key name), skipping empty
 * values and the `signature` / `response_signature_string` fields.
 * Example from Flitt's docs: secret "test" + {amount:1000, currency:"GEL",
 * merchant_id:1549901, order_desc:"Test payment", order_id:"TestOrder2",
 * server_callback_url:"http://myshop/callback/"} signs the string
 * "test|1000|GEL|1549901|Test payment|TestOrder2|http://myshop/callback/"
 * → cd0edb710cbbdb6c2a4d965cdb91fdfabc343215. (The hash printed next to that
 * example in the docs doesn't match its own string; this algorithm was checked
 * against Flitt's live test API, which accepts it.)
 */
function flittSignature(secret, params) {
  var parts = [secret];
  Object.keys(params)
    .sort()
    .forEach(function (k) {
      var v = params[k];
      if (k === "signature" || k === "response_signature_string") return;
      if (v === undefined || v === null || String(v) === "") return;
      parts.push(String(v));
    });
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_1,
    parts.join("|"),
    Utilities.Charset.UTF_8,
  );
  return bytes
    .map(function (b) {
      return ((b + 256) % 256).toString(16).padStart(2, "0");
    })
    .join("");
}

// ---------------------------------------------------------------------------
// Helpers + manual tools (run from the Apps Script editor)
// ---------------------------------------------------------------------------

function str_(v) {
  return v == null ? "" : String(v).trim();
}

function esc_(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Run once after pasting the code: creates the sheet and asks for permissions. */
function setup() {
  getSheet_();
  console.log("Sheet ready. Emails left today: " + MailApp.getRemainingDailyQuota());
}

/** Sends a sample confirmation email to yourself (both languages). */
function testEmail() {
  var me = Session.getEffectiveUser().getEmail();
  var date = Utilities.formatDate(new Date(Date.now() + 7 * 86400000), "Asia/Tbilisi", "yyyy-MM-dd");
  sendConfirmation_({ name: "Test", email: me, phone: "", seats: 2, date: date, lang: "ka" });
  sendConfirmation_({ name: "Test", email: me, phone: "", seats: 2, date: date, lang: "en" });
  console.log("Sent 2 test emails to " + me);
}

/** Checks the Flitt signature against the example in Flitt's docs. */
function testFlittSignature() {
  var sig = flittSignature("test", {
    server_callback_url: "http://myshop/callback/",
    order_id: "TestOrder2",
    currency: "GEL",
    merchant_id: 1549901,
    order_desc: "Test payment",
    amount: 1000,
  });
  console.log(sig === "cd0edb710cbbdb6c2a4d965cdb91fdfabc343215" ? "OK " + sig : "MISMATCH " + sig);
}
