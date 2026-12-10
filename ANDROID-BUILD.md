# Building the Android app

The Android app is the same Cheqlist app wrapped as a real Android app (Capacitor). It keeps its own storage,
so clearing Chrome's data does not touch it, and it schedules reminders with the phone's alarm system,
so they arrive even when the app is closed.

## One-time setup (about 10 minutes)
1. Upload everything in this folder to your GitHub repo `Cheqlist`, keeping the folder structure:
   `index.html, style.css, script.js, sw.js, package.json, capacitor.config.json, .gitignore, ANDROID-BUILD.md,`
   `scripts/build-android.js, android-res/ (whole folder), .github/workflows/build-android.yml`
   (On a computer: drag the unzipped contents into GitHub's "Add file > Upload files".
   Hidden folders like `.github` may need GitHub Desktop or `git`; or create the file with
   "Add file > Create new file" and type the path `.github/workflows/build-android.yml`.)
2. Repo > Settings > Actions > General > Workflow permissions: choose "Read and write permissions", Save.
3. Repo > Actions > "Build Android app" > Run workflow. Takes about 5 to 10 minutes.
4. When it finishes, open the repo's Releases page, and download `cheqlist.apk` on your phone.
   Open it; Android will ask to allow installs from your browser or Files app. Allow it, install.
5. Open the app and press "Enable notifications". Allow notifications (and "Alarms & reminders" if asked).

## Moving your existing tasks into the app
In the old web app: Backup and restore > Copy backup. In the new app: Backup and restore > paste into the box >
Restore from pasted backup > Replace.

## Updating later
1. Upload the changed files to the repo. The build starts by itself (Actions tab shows it) and publishes a new release.
2. Next time anyone opens the installed app (and is online), it shows "A new version of Cheqlist is available".
   Tap Download, open the downloaded file and tap Install. It installs over the old one and keeps the tasks.
Android does not allow apps to install updates silently, so that one Install tap is always needed.
The app checks at most once every 6 hours. The version number is shown at the bottom of Backup and restore.
Updates only install over the old app if every build is signed with the same key (see below).

## Signing key (important)
- Without secrets, builds use the key in `android-res/todo-fallback.keystore`. It is public in your repo, so
  anyone could sign an app that installs over yours.
- Better: your own private key, kept in four repository secrets. The key itself is never committed.
  1. Open a Codespace (it has Java) or any computer with Java and run:
     `keytool -genkeypair -keystore cheqlist.keystore -alias cheqlist -keyalg RSA -keysize 2048 -validity 36500`
     Choose a password (use it for both the store and the key) and fill in any name.
  2. `base64 -w0 cheqlist.keystore` prints one long line.
  3. Repo Settings > Secrets and variables > Actions > New repository secret, four times:
     ANDROID_KEYSTORE_BASE64 (that long line), ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS (`cheqlist`),
     ANDROID_KEY_PASSWORD (the same password).
  4. Keep a copy of the keystore file and the password somewhere safe (not in the repo). Lose it and you cannot update.
- Android refuses to install an update signed with a different key. Switching to your own key therefore needs ONE
  reinstall, and uninstalling erases the app's data. Safe order:
  1. In the app: Backup and restore > Save backup file (it goes to your Downloads folder and survives uninstalling).
  2. Add the four secrets, then push any change so a build is made with the new key.
  3. Uninstall the old Cheqlist, install the new cheqlist.apk, then Backup and restore > Restore from file.
  After that, every update installs over the previous one as usual.

## Weekly backup file
Once a week (and when you press the button) the app saves `Cheqlist-backup-YYYY-MM-DD.json` in the Downloads folder.
It keeps the newest 8. Needs Android 10 or newer; on older phones use "Copy backup". The switch in
Backup and restore turns the weekly copy off.

## Voice typing
The microphone button beside the task box and the Speak button under a description open a "Listening" screen drawn by the app.
It uses Android's `SpeechRecognizer` directly, so the build adds the `RECORD_AUDIO` permission and a `<queries>` entry for
`android.speech.RecognitionService` (needed on Android 11 and newer). The first tap asks for the microphone permission. If it is
refused, or the phone has no recogniser, the app falls back to the phone's own voice screen (`RecognizerIntent`), which needs
no permission. It needs a speech service on the phone (normally the Google app) and often internet.
The Java was compiled here only against stand-in Android classes, so the first real test is on a phone: tap the microphone,
allow the microphone, say a few words, and watch them appear on the Listening screen and then in the box.

## Help section
The Help drop-down in `index.html` (above *More info*) is plain HTML: topics are `<details class="help-topic">` and questions are
`<details class="help-q">`. To change an answer, edit the text there; no script is involved.

## If reminders do not arrive
Settings > Apps > Cheqlist > Battery > Unrestricted (some brands, e.g.
Xiaomi, Oppo, Vivo, OnePlus, also have an "Autostart" switch) and Notifications must be on.

## What is and is not verified
Verified here: the app logic against mocked phone plugins, the real drag-and-drop in a browser, and that the
build script generates a valid Android project. NOT verified here: compiling the APK and notification delivery
on a real phone, because this environment cannot reach Android's build servers. The first workflow run is the
first real build; if it fails, open the failed run's log and send me the red lines.

## Home-screen widget

The build also adds a small "Cheqlist: today" widget (files in `android-widget/` and the `widget_*` / `today_widget*` files in `android-res/`). It shows today's tasks (the app hands it the list whenever tasks change). Tapping a task on the widget ticks it; the app picks that up the next time it opens. Add it with the "Add widget" button inside the app, or long-press the home screen, open Widgets and add "Cheqlist: today".
