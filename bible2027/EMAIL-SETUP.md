# Bible 2027 daily email: setup

> **Phone reminders (ntfy) need none of this setup.** `.github/workflows/bible2027-ntfy.yml` queues each
> next-morning reading on public ntfy.sh topics (`bible2027-<pace>-<c|p>-<start month>-<7am|8am>`),
> and ntfy delivers it at 7am or 8am Lagos, whichever topic the reader chose. No accounts, keys or database. To pause it, set the repository variable
> `B27_NTFY_DISABLED` to `true`. Topics on ntfy.sh are open: anyone who knows a name can read it, and
> could also post to it. If that is ever abused, an ntfy paid plan can reserve the topic names.

Turning on the email sign-up takes about 30 minutes, once. Until then the
form stays hidden and the mailer workflow is switched off.

How it fits together:

- **Page** (`bible2027/`): sign-up form → Supabase functions `b27_subscribe`,
  `b27_confirm` and `b27_unsubscribe`. These use the public key and can never
  read the list.
- **Supabase**: the table `b27_subscribers`, with row-level security on and no
  public access.
- **GitHub Actions** (`.github/workflows/bible2027-mailer.yml`): sends
  confirmation emails and the 5:30am Lagos reading through Brevo's API.

## 1. Supabase (database)

1. Create a new project at supabase.com, named for example `bible2027`. Pick a
   region close to Nigeria, such as Frankfurt or London.
2. Open **SQL Editor**, paste all of `bible2027/supabase.sql`, and run it.
3. Open **Project Settings → API keys** and note:
   - the **Project URL**, `https://<ref>.supabase.co`
   - the **publishable** key (or the legacy `anon` key). This one is public.
   - the **secret** key (or the legacy `service_role` key). Keep it private:
     it goes only into GitHub secrets, never into the page.
4. Put the URL and the publishable key into `bible2027/config.js`, then commit.

## 2. Brevo (sending)

1. Create a free account at brevo.com. The free plan sends 300 emails a day.
2. Go to **Senders, Domains & Dedicated IPs → Domains** and add your domain.
   Add the DNS records Brevo shows (verification code, DKIM and DMARC) at your
   DNS host, then wait until each record shows as verified. Without them, Gmail
   will send these emails to spam.
3. Under **Senders**, add the sending address, for example `bible@yourdomain`.
4. Go to **SMTP & API → API keys** and generate a key.

## 3. GitHub (repository settings)

Go to **Settings → Secrets and variables → Actions**.

| Kind     | Name                       | Value                                  |
|----------|----------------------------|----------------------------------------|
| Secret   | `B27_SUPABASE_URL`         | Project URL from step 1                |
| Secret   | `B27_SUPABASE_SERVICE_KEY` | secret / service_role key from step 1  |
| Secret   | `BREVO_API_KEY`            | Brevo API key                          |
| Variable | `B27_MAIL_FROM`            | the verified sender address            |
| Variable | `B27_MAIL_FROM_NAME`       | e.g. `Bible 2027`                      |
| Variable | `B27_MAIL_REPLY_TO`        | optional: where replies should go      |
| Variable | `B27_MAILER_ENABLED`       | `true` (turns the workflow on)         |

## 4. Test before you share

1. **Actions → Bible 2027 Mailer → Run workflow**, with job `daily` and
   *dry run* ticked. It should finish green and send nothing.
2. Sign up on the page with your own address. Within 15 minutes you should get
   the confirmation email. Click it.
3. Run the workflow with job `daily`. If today is your Day 1, or the day
   before it, the reading email arrives.
4. Click **Unsubscribe** in that email. The page confirms, and the row is gone.

## 5. On-time delivery (recommended)

GitHub's own schedule can start runs late. As the devotion emails already do,
add two cron-job.org jobs that call the workflow:

- **URL:** `https://api.github.com/repos/TheSecuredAnalyst/thesecuredanalyst.github.io/actions/workflows/bible2027-mailer.yml/dispatches`
- **Method:** POST
- **Headers:**
  - `Authorization: Bearer <token>`. Use a fine-grained token for this
    repository only, with *Actions: read and write*.
  - `Accept: application/vnd.github+json`
- **Body for the daily job:** `{"ref":"main","inputs":{"job":"daily"}}`.
  Schedule it for 05:30 Africa/Lagos.
- **Body for the confirmations job:** `{"ref":"main","inputs":{"job":"confirmations"}}`.
  Schedule it every 5 minutes.

Duplicate runs are harmless: each subscriber is marked as sent for the day.

## Privacy and safety notes

- Double opt-in: nobody gets daily mail until they click the confirmation link.
- Unconfirmed sign-ups are deleted after 14 days.
- Unsubscribing deletes the address.
- Only email, first name, pace, order, start date and Bible version are stored.
  Reading progress never leaves the reader's device.
- The repository is public, so Actions logs are public. The mailer logs only
  counts and row numbers, and masks any email address that appears in an
  error message.
- Brevo's free plan allows 300 emails a day. The workflow log warns when the
  number of subscribers due on a day passes 280.
