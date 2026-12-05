# Registration + confirmation emails — free backend

The website is static (Cloudflare). This folder holds the only "server" part:
a **Google Apps Script** attached to a **Google Sheet**. It runs on Google's
infrastructure under your Google account. It costs nothing and there's no server
for you to host or maintain.

```
Website form ──POST──▶ Apps Script web app ──▶ new row in the Google Sheet
                                             └─▶ confirmation email (Gmail) + calendar invite
```

| Need | How it's solved | Cost |
|---|---|---|
| Email confirmation (mandatory) | Apps Script sends a bilingual HTML email from your Gmail, with an `.ics` calendar invite and an "Add to Google Calendar" link | Free. Limit: ~100 recipients/day on a regular Gmail account, 1,500/day on Google Workspace |
| Register without leaving the site | Native form in a popup on the site, matching the site's design | Free |

Until `src/config.json → backend.endpoint` is filled in, the site behaves
exactly as before (the Register button is a `mailto:` link).

> **Stopgap if you keep using Google Forms for now:** in the form, open
> Settings → Responses → *Collect email addresses: Responder input* and
> *Send responders a copy of their response: Always*. Google then emails each
> respondent a plain copy of their answers. It's free, but you can't change the
> text, and it doesn't include the date or address the way the email below does.

---

## Set up registration (≈10 minutes, once)

Use the Google account that should **send** the emails. Confirmations come
from that account's Gmail address, and replies go to `info@playbacktheatre.ge`.

1. Create a new Google Sheet, e.g. **"Playback — registrations"**.
2. In the Sheet: **Extensions → Apps Script**. Delete the sample code and paste
   the whole of [`Code.gs`](Code.gs). Check the `CONFIG` block at the top:
   sender name, reply-to, start time, `maxSeatsPerPerformance` (0 = unlimited)
   and `notifyEmail`. Press **Save**.
3. In the function dropdown pick **`setup`** → **Run**. Google asks for
   permissions (Sheets, sending email). If it says *"Google
   hasn't verified this app"*, choose **Advanced → Go to … (unsafe)**. That's
   expected: it's your own script. A **Registrations** tab appears in the Sheet.
4. Run **`testEmail`**. You should receive two sample confirmations (Georgian
   and English). Check how they look, including in the spam folder.
5. **Deploy → New deployment** → gear icon → **Web app**:
   - *Execute as:* **Me**
   - *Who has access:* **Anyone**

   → **Deploy** → copy the **Web app URL** (`https://script.google.com/macros/s/…/exec`).
6. In this repo, put the URL into `src/config.json`:

   ```json
   "backend": { "endpoint": "https://script.google.com/macros/s/…/exec", ... }
   ```

   Then rebuild and deploy the site:

   ```bash
   npm run build
   ```

   ```bash
   npm run deploy
   ```

7. Register once on the live site with your own email. The row should appear
   in the Sheet with `Email status = sent`, and the email should arrive.

### Changing the script later

After editing `Code.gs`, **Deploy → Manage deployments → ✏️ (edit) → Version:
New version → Deploy**. This keeps the same URL. Choosing "New deployment"
instead creates a *new* URL, and then `config.json` must be updated.

### Daily use

- The **Registrations** sheet is the guest list: filter by *Performance date*.
  To cancel someone, delete their row (this also frees their seats).
- `Email status` shows `sent`, or `failed: …` if Gmail refused the email (for
  example when the daily quota is used up). The registration is still saved,
  and the visitor is told that the email may be delayed.
- The same email can't register twice for the same date. The visitor sees
  "already registered" and gets no second email.
- Spam protection: a hidden "honeypot" field and a minimum fill-in time. Bots
  get a fake "success" and nothing is stored.
- One-off special events (`performance.special: true`, e.g. tkt.ge tickets)
  keep their own external link. The form appears only on the regular
  monthly performance.

---

## Limits and notes

- **Email quota:** each registration sends 1 email (2 if `notifyEmail` is
  set). On a regular Gmail account that's ~100 registrations per day. On
  Google Workspace it's 1,500.
- **Sender address:** emails come from the Gmail account that owns the script.
  `replyTo` sends replies to `info@playbacktheatre.ge`.
- **Privacy:** registrations live only in your Google Sheet. The script
  stores nothing else.
- **Testing the logic:** the request validation, duplicate/capacity checks
  and emails were tested in Node with Google's services mocked. Re-test with
  `testEmail` after edits.
- **Online donations** (e.g. Flitt) are out of scope for now. The Support
  section keeps its "get in touch about donations" mailto link.
