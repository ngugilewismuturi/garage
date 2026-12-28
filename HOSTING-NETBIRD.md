# Reaching the garage system from outside the shop (free), through NetBird

This was the way to reach the system from outside before it moved online. The online system (Render and Neon) is in [HOSTING.md](HOSTING.md); this guide is kept for the shop computer, in case the system ever goes back to it.

When this is done, the director can open the garage system from anywhere, on a phone or a laptop, as if they were inside the shop.

The system keeps running on the shop's Windows server PC, exactly as now, and the records and photos stay on that PC's disk. NetBird, a free private network, links the director's phone or laptop to that PC over the internet. Nothing is put on the open internet, nothing changes on the router, and there is no web address to buy. Inside the shop, everyone keeps using the shop address (for example `http://192.168.100.5:8787`), which keeps working when the internet is down.

**Cost: nothing.** NetBird's free plan covers up to 5 people and 100 devices, and needs no bank card. Only the people who open the system from outside need NetBird. Staff inside the shop do not.

**What it depends on:** the server PC being on, with power and internet, and the NetBird app switched on on the director's phone or laptop. A small UPS (battery) for the PC and the internet router keeps it going through short power cuts. When the shop has no power or no internet, the director cannot reach the system until it is back. Nothing is lost.

Plan about 45 minutes.

---

## Before you start

- The server PC runs the system as described in README.md: `serve.bat` starts with Windows, `never-sleep.bat` has been run, and the router gives the PC a fixed address.
- The garage's own Gmail address. It owns the NetBird network and sends the report emails.
- The director's email address, and their phone or laptop nearby for step 3.

---

## Step 1 – Create the NetBird network (free)

1. On the server PC, go to **app.netbird.io** and sign up with the garage's Gmail (choose **Continue with Google**). This account owns the network. Keep its password safe.
2. In the NetBird dashboard, open **Settings → Authentication**. Under **Peer Session Expiration**, set the period to **30 days** and save. Otherwise phones and laptops must sign in to NetBird again every day.

## Step 2 – Put the server PC on the network

1. In the NetBird dashboard, go to **Peers**, choose **Add Peer**, then **Generate Key**. Copy the key it shows. It works once, within 24 hours.
2. On the server PC, download NetBird for Windows from **netbird.io/download** and install it.
3. Click Start, type `cmd`, right-click **Command Prompt** and choose **Run as administrator**. Type this line, with your key in place of `PASTE-THE-KEY-HERE`, and press Enter:

   ```
   netbird up --setup-key PASTE-THE-KEY-HERE --hostname garage
   ```

4. In the same window, let the garage system through the Windows firewall for NetBird. Type this line and press Enter:

   ```
   netsh advfirewall firewall add rule name="Garage System 8787 NetBird" dir=in action=allow protocol=TCP localport=8787 remoteip=100.64.0.0/10 profile=any
   ```

5. Back in the NetBird dashboard, **Peers** now lists **garage** as connected.

NetBird runs as a Windows service: it starts by itself whenever the PC starts, even before anyone signs in. A PC added with a key, like this one, never has to sign in to NetBird again.

## Step 3 – Add the director (and anyone else who works from outside)

1. In the NetBird dashboard, go to **Team → Users** and choose **Invite User**. Type the director's email address.
   **Important:** the director must not create a NetBird account before this. NetBird cannot invite someone who already has an account.
2. The director opens the invitation email from NetBird and confirms it.
3. On the director's phone, install **NetBird** from the Play Store or the App Store. On a laptop, install it from **netbird.io/download**. Open it, choose **Connect**, and sign in with the email address that was invited.
4. With NetBird connected, open **`http://garage.netbird.cloud:8787`** in the browser and sign in to the garage system as usual.
5. To keep it as an app: on a phone, open the browser menu and choose **Add to Home screen**. In Chrome on a laptop, open the **⋮** menu, then **Cast, save, and share**, then **Install page as app**. It shows the garage logo.

If that name does not open, use the number shown next to **garage** in the dashboard's **Peers** list instead, for example `http://100.84.20.7:8787`.

Repeat this step for each person who works from outside: up to 5 people in all, counting the garage's own account.

## Step 4 – Email for the director's reports (Gmail, free)

The weekly and monthly reports are emailed from the garage's Gmail. You can skip this step: the reports are still made and kept in the system.

1. Sign in to the garage's Gmail on a computer, go to **myaccount.google.com**, then **Security**, and turn on **2-Step Verification**.
2. Go to **myaccount.google.com/apppasswords**. Type the name `Garage system` and press **Create**. Google shows a password of 16 letters, only once. This is not the Gmail password; it only lets the garage system send email.
3. On the server PC, open Command Prompt (the normal one, not as administrator) and type these two lines, with the garage's Gmail address and the 16 letters without spaces:

   ```
   setx SMTP_USER "the.garage@gmail.com"
   setx SMTP_PASS "abcdefghijklmnop"
   ```

4. Close the black garage window, then double-click `serve.bat` so the system starts again with the email details.
5. In the garage system, sign in as the director and open **Settings**. Find **Director's reports by email**:
   - type the director's email (two or more addresses can be separated by commas);
   - in **Web address of this system**, type `http://garage.netbird.cloud:8787`, so the links in the emails open from anywhere NetBird is connected;
   - press **Save settings**, then **Send a test email**, and check that it arrives.

If the Gmail password is ever changed, Google cancels the app password. Make a new one and repeat points 3 and 4.

## Step 5 – A copy of the records away from the shop (Google Drive, free)

The system already makes a backup every night at 21:00 in `backups\nightly` on the server PC. If that PC is stolen, burns or its disk fails, those copies go with it. Google Drive keeps a second copy:

1. On the server PC, install **Google Drive for desktop** (from google.com/drive/download) and sign in with the garage's Gmail.
2. Open it, click the gear, then **Preferences**. Under **Folders from your computer** (or **My Computer**), choose **Add folder**, pick `Garage System\backups\nightly`, tick **Sync with Google Drive** and press **Done**.
3. Do the same for the `Garage System\photos` folder.
4. Press **Save**.

From then on, each night's copy and every new photo goes to Google Drive by itself. **Do not add the `data` folder itself:** the system is always writing to it, so only the nightly copies are safe to copy.

Room: each nightly copy is a few MB, and a photo is about 0.25 MB after the system shrinks it. The free 15 GB (shared with the Gmail inbox) holds tens of thousands of photos.

---

## What happens by itself

- **Every Saturday at 20:00:** the weekly report for Sunday to Saturday is made and emailed to the director. **Every 1st of the month at 07:00:** the monthly report for the month before. Both are kept under **Reports → Saved reports**, and the dashboard shows a notice until the report is opened. The link in the email opens when NetBird is connected.
- **Every night at 21:00:** a backup in `backups\nightly` (the last 30 are kept), which Google Drive then copies.
- If the server PC was off at one of those times, the job is done as soon as the system starts again.

## Every week and every month

- **Every week:** in **Settings → Backups**, check the date of the last backup.
- **Every month:** open **drive.google.com**, choose **Computers**, and check that recent backups are there. Keep Windows updates on, and let the PC restart for them outside working hours.
- **Every month (phones and laptops):** when NetBird asks the director to sign in again, they open the app and sign in with the same email.

## If something goes wrong

- **`garage.netbird.cloud` does not open:** check that NetBird shows **Connected** on the phone or laptop. In the dashboard's **Peers** list, check that **garage** is connected. If it is not, the server PC is off or has no internet: check the power and the internet, then restart the PC.
- **NetBird is connected but the page says it cannot be reached:** the garage system is not running. On the server PC, sign in to Windows, or double-click `serve.bat`. Also check that the firewall line in step 2 was typed in an administrator Command Prompt.
- **After a power cut:** switch the PC on and sign in to Windows. The garage system and NetBird start by themselves. A technician can set the PC to switch itself on when the power comes back (in its BIOS, the setting is usually called "Restore on AC power loss").
- **The invitation fails or never arrives:** look in spam. If NetBird says the person already has an account, they signed up before the invite; NetBird's help page "User already belongs to another NetBird account" explains how to move them.
- **The shop address stopped working inside the shop:** the PC's address may have changed. On the server PC, type `ipconfig` in Command Prompt and compare. Ask whoever looks after the router to give the PC a fixed address.

## Updating the program

After the program changes, copy `server.js` and the `src`, `public` and `scripts` folders to the server PC (never the `data` folder), then close the black garage window and double-click `serve.bat`. Nothing changes in NetBird.

---

## For whoever maintains the system

- **The network:** NetBird Cloud, free plan (up to 5 users and 100 machines), owned by the garage's Gmail. The server PC joined with a one-off setup key and `--hostname garage`, so its name is `garage.netbird.cloud`. Machines joined with a setup key have no session expiry. Phones and laptops join by signing in as invited users; their sessions last 30 days (Settings → Authentication). The NetBird client runs as a Windows service.
- **Firewall:** the rule "Garage System 8787 NetBird" lets port 8787 in from NetBird's address range, 100.64.0.0/10. The rule from README.md still lets in the shop's own network. Nothing listens on the router, and NetBird only makes outgoing connections.
- **Who can reach what:** NetBird's default access policy lets every device in the network reach every other. To narrow it, make a policy in the dashboard that only lets the users' group reach the server PC on TCP 8787, and turn off the default policy.
- **Online rules:** requests through NetBird arrive from 100.64.0.0/10 addresses over NetBird's encrypted tunnel, as plain HTTP inside it, and keep the shop rules. The program applies its online rules (Secure cookie, HSTS, no starting passwords) to requests that come through a Cloudflare tunnel (they carry `CF-Connecting-IP`) and on a rented server with `HTTPS=1`.
- **Email:** `SMTP_USER` and `SMTP_PASS` are user environment variables on the server PC (set with `setx`) and are read when `serve.bat` starts. Never put them in the program folder, the database or the code. `src\mailer.js` sends through `smtp.gmail.com` on port 465 (TLS); `SMTP_HOST`, `SMTP_PORT` and `SMTP_SECURE` can change that. Links in the emails use **Settings → Web address of this system**, or the `PUBLIC_URL` environment variable if it is set.
- **Backups:** `src\scheduler.js` runs `src\backup.js` at 21:00. It writes `backups\nightly\garage-<time>.db`, keeps 30, and also copies to the backup folders set in Settings. Google Drive for desktop copies `backups\nightly` and `photos` off the PC. To restore: stop the system, put the backup file in place of `data\garage.db` (and delete `garage.db-wal` and `garage.db-shm` beside it), copy the photos back, and start the system again.
- **Starting without a Windows sign-in:** the system starts from the Startup folder, so it waits for someone to sign in to Windows. A technician can instead start `serve.bat` from Task Scheduler (trigger: At startup; run whether the user is signed in or not, as the same Windows user so the email details are found) and then remove the Startup shortcut.
- **Other ways:** `HOSTING-CLOUDFLARE.md` gives the system a public web address that opens in any browser without an app, through a Cloudflare tunnel; it needs a domain, paid yearly. `deploy\ORACLE-HOSTING.md` moves the system to a rented Ubuntu server, with its kit.
