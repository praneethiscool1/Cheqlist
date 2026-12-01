<div align="center">

<img src="icon-192.png" alt="Cheqlist logo" width="96" height="96">

# Cheqlist

**A calm daily checklist that reminds you, even when the app is closed.**

[![Build Android app](https://github.com/praneethiscool1/Cheqlist/actions/workflows/build-android.yml/badge.svg)](https://github.com/praneethiscool1/Cheqlist/actions)
![Platform](https://img.shields.io/badge/platform-Android%20%7C%20Web-1fb874)
![No tracking](https://img.shields.io/badge/data-stays%20on%20your%20phone-5b6cff)

</div>

---

## What it does

| | |
|---|---|
| **Days, not endless lists** | Tasks are grouped by date, so today is always on top and tomorrow is ready. |
| **Smart order** | Tasks with a deadline come first (nearest first), then red, yellow, green, and no colour. Drag any task to arrange a day your own way. |
| **Repeating tasks** | Every day, weekdays, week, month or a custom gap. Tick one and the next appears by itself. |
| **Reminders that work** | Pick a date and a time with the roller picker. Overdue tasks are flagged, a notice arrives the evening before and the morning of a due day, and you can snooze from the notification. |
| **Undo, search and filter** | Undo a delete or a tick, search your tasks, filter by to do, done, overdue or colour, and move unfinished tasks from earlier days to today in one tap. |
| **Home-screen widget** | An optional widget shows today's tasks. Tap a task on it to tick it. Add it from inside the app. |
| **Light and dark** | Follows your phone's theme. |
| **Private by design** | No account and no servers. Everything is saved on your device. A weekly backup file goes to your Downloads folder, and you can restore from it. |
| **Self-updating** | The Android app checks GitHub for new versions and offers a one-tap download. |

## Install

**Android:** open the [latest release](https://github.com/praneethiscool1/Cheqlist/releases/latest), download `cheqlist.apk`, and tap Install. Later versions install over the top and keep your tasks.

**Web:** open the GitHub Pages site and use *Add to Home Screen*. The web version has no notifications (it only shows messages while the page is open). Reminders need the Android app.

## How it is built

Plain HTML, CSS and JavaScript, with no framework and no build step for the web app. The Android app wraps the same code with [Capacitor](https://capacitorjs.com), plus a small native plugin for notification settings, update links and the widget.

```
index.html · style.css · script.js     the whole app
sw.js · manifest.webmanifest           offline and installable web app
scripts/build-android.js               prepares the Android project
android-widget/ · android-res/         home-screen widget (Java and resources)
.github/workflows/                     builds and publishes the APK
release-notes.txt                      what's new, shown in the app
```

## Releasing

Every push to `main` builds the APK on GitHub Actions and publishes it as release `android-v<run number>`. Installed apps read that release to find updates. The repository must stay **public** for the app to see releases without signing in. Signing keys live in GitHub Secrets and are never committed. See [ANDROID-BUILD.md](ANDROID-BUILD.md) for the full details.

## Honest limits

- Reminders on Android depend on the phone allowing notifications, exact alarms and unrestricted battery use. The app's *Reminder check* drop-down shows each one and can send a test reminder.
- Data lives only on your device. Use *Backup and restore* before changing phones.

---

<div align="center">
Made by <a href="https://github.com/praneethiscool1">Praneeth</a>, because every checklist app was either too busy or too empty.
</div>
