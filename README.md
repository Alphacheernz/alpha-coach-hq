# Alpha Coach HQ

Coaching hub for Alpha Cheer: class rosters and roll call, lesson plans (with the prep-class worksheet), drill videos, tumble skill progress, injury reports with admin approval, follow-ups, coach hours, season and term setup, and a parent view.

Everyone logs in with a **username and password**. The admin creates every login; nobody can sign themselves up.

| Who | What they can do |
|---|---|
| **Admin** | Everything, plus Users & Logins, Season Setup, settings, approving injury reports, follow-ups, coach hours and reports |
| **Coach** | Their classes, roll call, plans, drills, progress, notes, injury reports, reports to admin. Can’t change admin settings or approve injury reports |
| **Parent** | Their own children only: profile, classes, tumble skills, approved injury reports, homework and videos. Can report an injury or absence for their child |

These permissions are enforced by the database (Supabase row-level security in `supabase/schema.sql`), not just hidden in the app.

---

## How it fits together

- **GitHub Pages** hosts the app: `index.html` and `config.js`.
- **Supabase** (free plan to start) provides the logins, the database and video and document storage.

## Setup (about 20 minutes, one time)

### 1. Create the Supabase project
1. Go to <https://supabase.com>, sign up, and click **New project**. Name it `alpha-coach-hq`, pick a strong database password (save it somewhere safe) and choose the **Sydney** region (closest to NZ).
2. When it’s ready, open **SQL Editor → New query**. Paste in all of `supabase/schema.sql` and click **Run**.
3. Open a new query, paste in all of `seed.sql` (from the zip Claude gave you, not from GitHub) and click **Run**. This loads your classes, class times, 59 athletes, skill levels, 2026–2027 terms and your tumble template. It is deliberately kept out of this repository because it contains children’s names.

### 2. Turn off public sign-ups
**Authentication → Sign In / Providers**: turn off **Allow new users to sign up**. Leave the **Email** provider on. Usernames are stored as hidden emails like `jackie@users.alphacoachhq.app`, so nobody needs a real email address.

### 3. Add the account-management function
**Edge Functions → Deploy a new function → Via editor**
- Name it exactly `admin-users`.
- Replace the example code with all of `supabase/functions/admin-users/index.ts`.
- Click **Deploy**.

### 4. Connect the app to Supabase
In Supabase, go to **Project Settings → API**. Copy the **Project URL** and the **anon public** key into `config.js`:

```js
window.APP_CONFIG = {
  supabaseUrl: "https://YOUR-PROJECT.supabase.co",
  supabaseAnonKey: "eyJ…",
  usernameDomain: "users.alphacoachhq.app"
};
```
The anon key is meant to be public. What each person can see is controlled by the database permissions.

### 5. Publish on GitHub Pages
1. Push this folder to a GitHub repository.
2. In the repository, go to **Settings → Pages**, set **Source: Deploy from a branch**, **Branch: `main` / root**, and click **Save**.
3. After a minute, your app is live at `https://YOUR-GITHUB-NAME.github.io/alpha-coach-hq/`.

### 6. Create your admin login
1. Open the app and click **First-time setup: create the admin account**.
2. Enter your name, a username (for example `jackie`) and a password. This only works while no admin exists.
3. Then go to **Admin → Users & Logins** to create logins for coaches and parents. Each new login gets a temporary password, which they change the first time they log in.

### 7. Assign coaches to classes
Go to **Admin → Season Setup → Coaches by class** and assign coaches for each year.

---

## Day to day

- **New coach or family:** Admin → Users & Logins → **New login**. For a parent, tick each of their children. **Copy message** gives you a ready-to-send text with the link, username and temporary password.
- **Forgotten password:** Admin → Users & Logins → **Reset password**.
- **Someone leaves:** **Edit → Switch off login** (you can switch it back on later) or **Delete**.
- **New term in Class Manager:** add the new classes and athletes (Athletes → **Import from Class Manager** with a CSV export), or ask Claude to re-sync them.

## Files

| File | What it is |
|---|---|
| `index.html` | The whole app |
| `config.js` | Your Supabase connection settings |
| `supabase/schema.sql` | Tables, permissions, storage. Run once, safe to re-run |
| `seed.sql` (not in GitHub) | Starting data from Class Manager (Term 4 2026). Kept private because it has athletes’ names |
| `supabase/functions/admin-users/index.ts` | Creates and manages logins (admin only) |

## Costs and limits
The Supabase free plan covers a club this size: 500 MB of database and 1 GB of file storage. Video uploads are capped at 50 MB each, so short clips work best. If you upload a lot of video, Supabase Pro is US$25/month, or use YouTube/Drive links instead. GitHub Pages is free.

## Privacy
Athlete data (names, injury reports) lives in your own Supabase project. Only logged-in staff see the full roster. Parents see only their linked children, and only injury reports an admin has approved. Uploaded videos and documents are private and are opened through short-lived links.
