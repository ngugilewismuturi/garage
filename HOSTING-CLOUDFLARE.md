# Reaching the garage system from outside the shop, with a web address of your own

This way needs a domain name, which costs a small fee every year. The free way, with nothing to pay, is in `HOSTING.md`. Use this one only if the director should be able to open the system from any browser without installing anything.

When this is done, the director can open the garage system from anywhere, on a phone or a computer, at a web address such as `https://records.mygarage.co.ke`, with the padlock (HTTPS).

The system keeps running on the shop's Windows server PC, exactly as now, and the records and photos stay on that PC's disk. A free Cloudflare tunnel carries the visits from the internet to the PC: nothing changes on the router, and no door is opened into the shop's network. Inside the shop, everyone keeps using the shop address (for example `http://192.168.100.5:8787`), which keeps working when the internet is down.

**Cost:** Cloudflare's tunnel and its email check are free. The only cost is the web address (a domain name), paid once a year to the registrar. A `.co.ke` renews at about KSh 1,500 a year, and is often cheaper in the first year.

**What it depends on:** the server PC being on, with power and internet. A small UPS (battery) for the PC and the internet router keeps it going through short power cuts. When the shop has no power or no internet, the director cannot reach the system until it is back. Nothing is lost.

Plan about an hour, plus waiting for the domain to become active (usually under an hour, sometimes a day).

---

## Before you start

- The server PC runs the system as described in README.md: `serve.bat` starts with Windows, `never-sleep.bat` has been run, and the router gives the PC a fixed address.
- The garage's own Gmail address, for the Cloudflare account and the report emails.
- M-Pesa or a bank card, to pay for the domain.

---

## Step 1 – Buy the web address (domain)

1. On a Kenyan registrar's website (for example Truehost, which takes M-Pesa), search for a name such as `mygarage.co.ke` and buy it for at least a year.
2. Keep the registrar sign-in safe. You need it once in step 2, and every year to renew. **If the domain is not renewed, the address stops working.**

## Step 2 – Put the domain on Cloudflare (free)

1. Go to **dash.cloudflare.com** and sign up with the garage's Gmail.
2. Choose **Add a domain** (it may say **Onboard a domain**), type your domain and choose the **Free** plan.
3. Cloudflare shows two nameservers, with names like `ada.ns.cloudflare.com`. At your registrar, open the domain's settings, find **Nameservers**, choose your own nameservers and put Cloudflare's two in place of the old ones. Some registrars have a button that does this for you.
4. Wait until Cloudflare says the domain is **Active**. It also sends an email.

## Step 3 – Create the tunnel on the server PC

1. In the Cloudflare dashboard, go to **Networking → Tunnels** and choose **Create Tunnel**. Name it `garage`.
2. Cloudflare then shows how to install its connector. Choose **Windows**. It shows a command that starts with `cloudflared.exe service install` followed by a long code. Copy that command.
3. On the server PC, download and install **cloudflared** from the link on that page. (Or open Command Prompt and type `winget install --id Cloudflare.cloudflared`.)
4. Click Start, type `cmd`, right-click **Command Prompt** and choose **Run as administrator**. Paste the command from point 2 and press Enter.
5. Back in Cloudflare, the tunnel shows as **Healthy** within a minute.

The connector runs as a Windows service: it starts by itself whenever the PC starts, even before anyone signs in.

**Keep that long code private.** Anyone who has it can attach a computer to your tunnel. If it ever gets out, delete the tunnel in Cloudflare and make a new one.

## Step 4 – Publish the garage system

1. In **Networking → Tunnels**, open the `garage` tunnel. Under **Routes**, choose **Add route**, then **Published application**.
2. **Hostname:** type `garage` as the subdomain and pick your domain.
3. **Service URL:** `http://localhost:8787`
4. Save.

Now `https://garage.<your domain>` opens the garage sign-in page from any phone or computer. Test it on a phone with Wi-Fi turned off.

## Step 5 – Let only your own people reach it (strongly advised)

This puts an email check in front of the system. Before the sign-in page appears, Cloudflare asks for an email address and sends a code to it, and only the addresses you list can get a code. Strangers and robots never reach the garage system at all.

1. In the Cloudflare dashboard, open **Zero Trust**. The first time, choose a team name and the **Free** plan (free for up to 50 people).
2. Turn on email codes: go to **Integrations → Identity providers** (on some screens **Settings → Authentication**), choose **Add new** and pick **One-time PIN**.
3. Go to **Access controls → Applications** (on some screens **Access → Applications**) and choose **Add an application**, then **Self-hosted**.
   - Name: `Garage`. Domain: `garage.<your domain>`.
   - Add a policy: name `Garage people`, action **Allow**, include **Emails**, and list the email addresses of the director, the manager and anyone else who works from outside the shop.
   - Session duration: **1 week**, so they are not asked for a code every day.
4. Save, and test from a phone with Wi-Fi turned off. Open the address, type your email, type the code from the email, then sign in to the garage system as usual.

People inside the shop do not see this: they keep using the shop address. The code emails come from `noreply@notify.cloudflare.com`; if one does not arrive, look in the spam folder.

## Step 6 – Email for the director's reports (Gmail, free)

The weekly and monthly reports are emailed from the garage's Gmail. You can skip this step: the reports are still made and kept in the system.

1. Sign in to the garage's Gmail on a computer, go to **myaccount.google.com**, then **Security**, and turn on **2-Step Verification**.
2. Go to **myaccount.google.com/apppasswords**. Type the name `Garage system` and press **Create**. Google shows a password of 16 letters, only once. This is not the Gmail password; it only lets the garage system send email.
3. On the server PC, open Command Prompt (the normal one, not as administrator) and type these two lines, with the garage's Gmail address and the 16 letters without spaces:

   ```
   setx SMTP_USER "the.garage@gmail.com"
   setx SMTP_PASS "abcdefghijklmnop"
   ```

4. Close the black garage window, then double-click `serve.bat` so the system starts again with the email details.
5. In the garage system, open **Settings**, find **Director's reports by email**:
   - type the director's email (two or more addresses can be separated by commas);
   - in **Web address of this system**, type `https://garage.<your domain>`, so the links in the emails open from anywhere;
   - press **Save settings**, then **Send a test email**, and check that it arrives.

If the Gmail password is ever changed, Google cancels the app password. Make a new one and repeat points 3 and 4.

## Step 7 – A copy of the records away from the shop (Google Drive, free)

The system already makes a backup every night at 21:00 in `backups\nightly` on the server PC. If that PC is stolen, burns or its disk fails, those copies go with it. Google Drive keeps a second copy:

1. On the server PC, install **Google Drive for desktop** (from google.com/drive/download) and sign in with the garage's Gmail.
2. Open it, click the gear, then **Preferences**. Under **Folders from your computer** (or **My Computer**), choose **Add folder**, pick `Garage System\backups\nightly`, tick **Sync with Google Drive** and press **Done**.
3. Do the same for the `Garage System\photos` folder.
4. Press **Save**.

From then on, each night's copy and every new photo goes to Google Drive by itself. **Do not add the `data` folder itself:** the system is always writing to it, so only the nightly copies are safe to copy.

Room: each nightly copy is a few MB, and a photo is about 0.25 MB after the system shrinks it. The free 15 GB (shared with the Gmail inbox) holds tens of thousands of photos.

## Step 8 – Start using it

- The director opens `https://garage.<your domain>`, types the email code, and signs in. To keep it as an app: in Chrome, open the **⋮** menu, then **Cast, save, and share**, then **Install page as app**; on a phone, **Add to Home screen**. It shows the garage logo.
- Someone whose password is still a starting password, or one that was written in a file, cannot sign in from outside. They sign in once at the shop and choose their own password first.

---

## What happens by itself

- **Every Saturday at 20:00:** the weekly report for Sunday to Saturday is made and emailed to the director. **Every 1st of the month at 07:00:** the monthly report for the month before. Both are kept under **Reports → Saved reports**, and the manager's dashboard shows a notice until the report is opened.
- **Every night at 21:00:** a backup in `backups\nightly` (the last 30 are kept), which Google Drive then copies.
- If the server PC was off at one of those times, the job is done as soon as the system starts again.

## Every week and every month

- **Every week:** in **Settings → Backups**, check the date of the last backup.
- **Every month:** open **drive.google.com**, choose **Computers**, and check that recent backups are there. Keep Windows updates on, and let the PC restart for them outside working hours.
- **Every year:** renew the domain before it runs out. The registrar emails you first.

## If something goes wrong

- **The address shows a Cloudflare error page (for example "Bad gateway"):** the tunnel works but the garage system is not running. On the server PC, sign in to Windows, or double-click `serve.bat`.
- **The address does not load at all, or Cloudflare shows the tunnel as Down:** the server PC is off or has no internet. Check the power and the internet, then restart the PC.
- **After a power cut:** switch the PC on and sign in to Windows. The garage system and the tunnel start by themselves. A technician can set the PC to switch itself on when the power comes back (in its BIOS, the setting is usually called "Restore on AC power loss").
- **The code email does not arrive:** look in spam, and check that the address is on the list in step 5.
- **The shop address stopped working inside the shop:** the PC's address may have changed. On the server PC, type `ipconfig` in Command Prompt and compare. Ask whoever looks after the router to give the PC a fixed address.

## Updating the program

After the program changes, copy `server.js` and the `src`, `public` and `scripts` folders to the server PC (never the `data` folder), then close the black garage window and double-click `serve.bat`. Nothing changes in Cloudflare.

---

## For whoever maintains the system

- **The tunnel:** a remotely managed Cloudflare Tunnel named `garage`. Its connector, `cloudflared`, is installed as the Windows service "Cloudflared" with `cloudflared.exe service install <token>`. The published route sends `garage.<domain>` to `http://localhost:8787`. The tunnel only makes outgoing connections, so the router and the firewall need no change: the PC's firewall rule still only lets in the shop's own network.
- **Online rules for each request:** every request that comes through the tunnel carries Cloudflare's `CF-Connecting-IP` header. For those requests the program marks the sign-in cookie `Secure`, sends HSTS, refuses starting passwords and passwords that were written in files (`must_change = 2`), and writes the visitor's real address next to each failed sign-in in `data\server.log`. Requests from the shop network keep the shop rules. On a rented server with `HTTPS=1`, every request follows the online rules.
- **Cloudflare Access** (step 5) puts an email one-time PIN in front of the whole hostname. Its cookie is separate from the program's own sign-in.
- **Email:** `SMTP_USER` and `SMTP_PASS` are user environment variables on the server PC (set with `setx`) and are read when `serve.bat` starts. Never put them in the program folder, the database or the code. `src\mailer.js` sends through `smtp.gmail.com` on port 465 (TLS); `SMTP_HOST`, `SMTP_PORT` and `SMTP_SECURE` can change that. Links in the emails use **Settings → Web address of this system**, or the `PUBLIC_URL` environment variable if it is set.
- **Backups:** `src\scheduler.js` runs `src\backup.js` at 21:00. It writes `backups\nightly\garage-<time>.db`, keeps 30, and also copies to the backup folders set in Settings. Google Drive for desktop copies `backups\nightly` and `photos` off the PC. To restore: stop the system, put the backup file in place of `data\garage.db` (and delete `garage.db-wal` and `garage.db-shm` beside it), copy the photos back, and start the system again.
- **Starting without a Windows sign-in:** the system starts from the Startup folder, so it waits for someone to sign in to Windows. A technician can instead start `serve.bat` from Task Scheduler (trigger: At startup; run whether the user is signed in or not, as the same Windows user so the email details are found) and then remove the Startup shortcut.
- **A rented server instead:** the earlier plan for a rented Ubuntu server (Oracle Cloud), with its kit, is kept in `deploy\ORACLE-HOSTING.md`.
