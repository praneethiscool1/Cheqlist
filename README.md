<div align="center">

<img src="icon-192.png" alt="Cheqlist logo" width="96" height="96">

# Cheqlist

**A calm daily checklist that reminds you, even when the app is closed.**

[![Build Android app](https://github.com/praneethiscool1/Cheqlist/actions/workflows/build-android.yml/badge.svg)](https://github.com/praneethiscool1/Cheqlist/actions)
![Platform](https://img.shields.io/badge/platform-Android%20%7C%20Web-1fb874)
![No tracking](https://img.shields.io/badge/data-stays%20on%20your%20phone-5b6cff)

</div>

---

## Overview

Cheqlist is a personal to-do app built around **days**: tasks sit under the date they are for, today is always on top, and a reminder arrives when something is due. It is written in plain HTML, CSS and JavaScript and runs as a web app or as an Android app (an APK built automatically by GitHub Actions). There is no account and no server: your tasks are saved on your device.

## Features at a glance

- **Tasks by day**, with colour priority and drag-to-arrange
- **Reminders** by date and time, plus a notice the evening before and the morning of a due day (you choose both times in Settings; defaults 8:00 PM and 8:00 AM)
- **Repeating tasks** (daily, weekdays, weekly, monthly, custom)
- **Voice typing**: say a task or a description instead of typing it, on a listening screen inside the app
- **Undo**, **search** and **filter**, and one-tap **move to today**
- **Snooze** from the notification (10 minutes, 1 hour, tomorrow)
- **Animated name and logo**: the first page is titled **Tasks**; its title and logo play once by themselves when the app opens and each time you come back from Settings. The Settings page shows the same logo beside its title. Tapping the Tasks title, its logo, the Settings title or its logo plays a random effect (never the same one twice in a row)
- **Settings page**: swipe left, tap *Settings* in the bottom bar, or tap the gear for notifications, light/dark mode, widget, backup, updates, help and info, all in one uniform style
- **Home-screen widget** where tapping a task ticks it
- **Weekly backup file** in Downloads, with restore
- **Help** section in the app: 80+ plain-language questions and answers
- **Self-updating** Android app, light and dark themes, no tracking

**Install:** open the [latest release](https://github.com/praneethiscool1/Cheqlist/releases/latest), download `cheqlist.apk` and tap Install. Later versions install over the top and keep your tasks.

---

## The details

### Days, priority and order
Tasks are grouped by date. Within a day, tasks with a reminder time come first (nearest first), then red, yellow, green and no colour. This order is automatic for every day you have not rearranged. Drag any task to arrange that day your own way; from then on that day is left exactly as you put it (the app remembers this with a small flag on its tasks, so older lists that were left out of order are tidied once, and your dragged days are never touched). Tapping **Add** with no task name shows a "Give your task a name" pop-up and keeps everything else you chose. Tap a task's name to rename it, and tap or add a description under it. A task with no date goes in the "Anytime" list.

### Reminders
Give a task a date and a time with the roller picker. On Android the reminder is scheduled with the phone's alarm system, so it arrives when the app is closed. Overdue tasks are flagged, and the app posts a notice the evening before and the morning of a due day. Notifications can be switched off with the bell at the top. The web version has no notifications: it only shows messages while the page is open.

### Snooze
A task reminder has three buttons: *Snooze 10m*, *Snooze 1h* and *Tomorrow* (09:00). The same choices appear on the in-app overdue message.

### Repeating tasks
Choose *Repeat*: every day, weekdays, week, month, or a custom gap (every 2 to 365 days, or 2 to 52 weeks). A repeating task needs a date. Tick it and the next copy appears by itself, with the same reminder time. Only one open copy exists at a time, and deleting it ends the series. A monthly task on the 31st lands on the last day of shorter months.

### Voice typing
For the times you cannot type (cooking, eating, walking):
- A **microphone button** sits beside the task box. Tap it, speak, and the words appear in the box.
- Under a **description** box (when you add a task, or when you tap *Add description* or an existing description) there is a **Speak** button that adds what you say at the cursor.
- A **Listening screen** opens inside the app and shows your words live while you talk. It finishes by itself when you pause, or tap **Done**. **Cancel** throws the words away.
- Tap the button again to add more. Spoken text goes where the cursor is and respects the length limits.

In the Android app the first use asks for the **microphone** permission, and the phone's speech service (normally Google's) turns your voice into text. If you refuse the permission, the app falls back to the phone's own voice screen, which needs no permission. On the web it works only in browsers that provide speech recognition (such as Chrome); otherwise the button is hidden. Cheqlist never stores any audio.

### Undo, search, filter and carry-over
Deleting or ticking a task shows an **Undo** button for a few seconds. The search box finds words in task names and descriptions. Filters show *To do*, *Done*, *Overdue* or a colour. Unfinished tasks from earlier days are offered in a banner so you can **move them to today** in one tap, or one by one.

### Settings page
The app has two pages, like Instagram. The first is your tasks. **Swipe from right to left** (or tap *Settings* in the bottom bar, or the gear at the top right) to open **Settings**; swipe right, tap the arrow, or press Android's Back button to return. Settings holds the **Notifications** switch (and a shortcut to Android's notification settings), **Appearance** (Auto, Light, Dark), **Add widget**, **Backup and restore**, **Updates**, **Help** and **More info**. Every row uses the same card style. Under **Notifications** you can change the time of the **Evening notice** (tasks due tomorrow) and **Morning notice** (tasks due today); the change is saved on the phone and the alarms are re-set straight away. The bottom bar has two labelled tabs, *Tasks* and *Settings*, and the first time the app opens a small tip points out the swipe. Tapping the *Settings* title makes it bounce. Each page scrolls on its own, and the bottom bar shows which page you are on.

### Home-screen widget
An optional widget shows today's tasks. Tap a task to tick it; the app picks that up the next time it opens. Add it with the *Add widget* button on the Settings page, or from your home screen's widgets list.

### Backup and restore
Once a week (and whenever you press the button) the app saves `Cheqlist-backup-YYYY-MM-DD.json` in your Downloads folder and keeps the newest 8. This needs Android 10 or newer. *Restore from file* loads a backup again, after asking you to confirm. There is also a copy-and-paste backup for any phone or the web. The weekly copy can be switched off.

### Updates
The Android app checks GitHub for a newer release and offers a one-tap download. If GitHub's API is busy it reads the release page instead, so the check keeps working. Updates need the repository to stay **public**.

### Help inside the app
The **Help** drop-down on the Settings page (above *More info*) has topics such as getting started, reminders, repeating tasks, voice typing, backup, the widget, updates and what to do when something looks wrong. Each topic opens into questions, and each question opens into a short answer in simple words, including the unusual cases (missed reminders, a new phone, a refused permission).

### Privacy
Everything is stored on your device (browser or app storage). There is no account, analytics or server of ours. The only network use is the update check, and your phone's speech service if you use voice typing.

---

## How it is built

Plain HTML, CSS and JavaScript with no framework and no build step for the web app. The Android app wraps the same code with [Capacitor](https://capacitorjs.com), plus a small native plugin for notification settings, update links, backup files, voice typing and the widget.

```
index.html · style.css · script.js     the whole app
sw.js · manifest.webmanifest           offline and installable web app
scripts/build-android.js               prepares the Android project
android-widget/ · android-res/         widget, native plugin (Java) and resources
.github/workflows/                     builds and publishes the APK
release-notes.txt                      what's new, shown in the app
```

## Releasing

Every push to `main` (apart from edits to `.md` files) builds the APK on GitHub Actions and publishes it as release `android-v<run number>`. Installed apps read that release to find updates. The version name shown in the app is `1.<run number - 3>`. Signing keys live in GitHub Secrets and are never committed. See [ANDROID-BUILD.md](ANDROID-BUILD.md) for setup, the optional private signing key, and troubleshooting.

## Honest limits

- Reminders on Android depend on the phone allowing notifications (and exact alarms, which the app asks for once). Some phone brands also stop apps in the background to save battery.
- Voice typing needs a speech service on the phone (usually the Google app) and often an internet connection. It adds one spoken phrase per tap, and it may stop after a long pause.
- Data lives only on your device. Use *Backup and restore* before changing phones.

---

<div align="center">
Made by <a href="https://github.com/praneethiscool1">Praneeth</a>, because every checklist app was either too busy or too empty.
</div>
