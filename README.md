# ZION Time

A simple, fast time tracker for small teams, built to run free on Cloudflare (Workers + D1). Staff track their hours; a manager approves weeks, sees pay and super, and staff send fortnightly invoices.

![The timer bar](public/help/2-timer.jpg)

## Features

- **Track time your way:** a live timer, typing a duration (`1:30`, `45m`, `1.5`), dragging on a week calendar, **+ Add past time** for earlier days, or a timesheet grid with **Copy last week**.
- **Personal logins:** each person gets their own passcode and only sees their own time and invoices. The manager has a separate passcode.
- **Per-person activities:** shared activities for everyone, plus each person's own list they can add to, rename, recolour or hide.
- **Weekly submit and approve:** submitted and approved weeks lock so hours can't change after approval.
- **Daily goals** with a progress bar.
- **Team report (manager):** hours per person per day, hourly rate, super %, wages and total cost, CSV export, and approvals.
- **Fortnightly invoices:** once both weeks of a pay fortnight are approved, staff click **Submit invoice** and the manager is emailed an itemised invoice with the PDF attached.
- **Email notifications:** the manager is emailed when staff log time (as it happens or once a day) and when they submit a week.
- **Works across time zones:** staff and manager can be in different ones.
- **Built-in guide:** a "How to use" tab that walks through the screen from top to bottom.

No build step and no dependencies: one small Worker (`src/`), one HTML page (`public/index.html`) and a SQLite database (D1).

## Deploy your own (free Cloudflare account)

1. Install Wrangler and sign in:
   ```bash
   npx wrangler login
   ```
2. Create the database and paste its ID into `wrangler.jsonc` (`database_id`):
   ```bash
   npx wrangler d1 create zion-time
   ```
3. Create the tables:
   ```bash
   npx wrangler d1 execute zion-time --remote --file schema.sql
   ```
4. Set your web address in `wrangler.jsonc` (`routes`, a domain on your Cloudflare account). Or remove `routes` and set `"workers_dev": true` to use a free `*.workers.dev` address.
5. Set three secrets. Use long random values:
   ```bash
   npx wrangler secret put MANAGER_CODE     # the manager's passcode
   npx wrangler secret put SESSION_SECRET   # signs sign-in cookies
   npx wrangler secret put TEAM_CODE        # extra signing secret (not a login)
   ```
6. Deploy:
   ```bash
   npx wrangler deploy
   ```
7. Optional, for emails: change `MAIL_FROM` and `APP_URL` in `wrangler.jsonc`, then turn on sending for a **subdomain**, so your main domain's mail records are left alone:
   ```bash
   npx wrangler email sending enable time.example.com
   ```
   On the free plan Cloudflare only delivers to verified addresses, so also run `npx wrangler email routing addresses create you@example.com` and click the link it emails you. Then use **Send a test email** in the Team report.
8. Open the site, sign in with your manager passcode, go to **Team report**, add your people and click **Make code** to create each person's login.

Changing `MANAGER_CODE`, `SESSION_SECRET` or `TEAM_CODE` signs everyone out.

### Updating an existing install

New database changes are in `migrations/`. Run any you haven't applied yet, in order:

```bash
npx wrangler d1 execute zion-time --remote --file migrations/0008_notifications.sql
```

## Run it locally

Copy `.dev.vars.example` to `.dev.vars`, then:

```bash
npx wrangler d1 execute zion-time --local --file schema.sql
npx wrangler dev
```

## Settings to change

- Currency and the manager's time zone: the top of `src/worker.js` (default `AUD`, `Australia/Sydney`).
- Who invoices are addressed to, and which Monday pay fortnights start on: **Team report** in the app.
- Brand colours and fonts: the `:root` variables at the top of `public/index.html`.
