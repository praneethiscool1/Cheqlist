// To-Do Checklist: plain JavaScript (plus the small SortableJS file for drag-and-drop).
// Runs in two places with the same code:
//   1) as a web app / installed web app (GitHub Pages), and
//   2) inside the Android app (built with Capacitor), where it also uses native
//      scheduled notifications and native storage.
// Tasks are saved in localStorage; the Android app also mirrors them into native storage.
(function () {
  'use strict';

  // Guard: never start twice on one page (that would create duplicate timers and notifications).
  if (window.__todoChecklistStarted) return;
  window.__todoChecklistStarted = true;

  var STORAGE_KEY = 'todo-checklist-v1'; // same key as older versions, so saved tasks still load
  var BACKUP_KEY = 'todo-checklist-v1-unreadable-backup';
  var COLORS = ['green', 'yellow', 'red'];
  var CHECK_EVERY_MS = 10000;             // how often the open app looks for due reminders
  var ON_TIME_WINDOW_MS = 2 * 60 * 1000;  // a reminder up to 2 minutes late still counts as "on time"
  var DESC_MAX = 1000;
  var MAX_NID = 2000000000;               // native notification ids stay below this
  var CHANNEL_ID = 'reminders';
  var DIGEST_BASE = 2000000000;           // ids above this are the daily "tasks due" notices (below the test id)
  var DIGEST_EVENING_KEY = 'todo-digest-evening'; // "tasks due tomorrow": the time is chosen in Settings (default 8:00 PM)
  var DIGEST_MORNING_KEY = 'todo-digest-morning'; // "tasks due today": the time is chosen in Settings (default 8:00 AM)
  var digestTimes = { evening: '20:00', morning: '08:00' };
  (function () {
    try {
      var e = localStorage.getItem(DIGEST_EVENING_KEY), m = localStorage.getItem(DIGEST_MORNING_KEY);
      if (e && /^([01]\d|2[0-3]):[0-5]\d$/.test(e)) digestTimes.evening = e;
      if (m && /^([01]\d|2[0-3]):[0-5]\d$/.test(m)) digestTimes.morning = m;
    } catch (err) { /* storage unavailable: the defaults stay */ }
  })();
  var UNDO_MS = 7000;                     // how long an "Undo" button stays on screen
  var ACTION_TYPE_ID = 'TASK_ALERT';      // the Snooze buttons on an overdue notification
  var SNOOZE_ACTIONS = { snooze10: 'm10', snooze60: 'h1', snoozeTomorrow: 'tomorrow' };
  var BACKUP_EVERY_MS = 7 * 24 * 3600 * 1000; // automatic backup file: once a week
  var AUTO_BACKUP_OFF_KEY = 'todo-auto-backup-off';
  var LAST_BACKUP_KEY = 'todo-last-backup';

  // ---------- Page elements ----------
  var form = document.getElementById('add-form');
  var taskInput = document.getElementById('task-input');
  var descInput = document.getElementById('new-desc');
  var draftSlot = document.getElementById('draft-pills');
  var newColorSlot = document.getElementById('new-color-slot');
  var listEl = document.getElementById('task-list');
  var emptyEl = document.getElementById('empty');
  var remindersEl = document.getElementById('reminders');
  var filterBar = document.getElementById('filter-bar');
  var searchInput = document.getElementById('search-input');
  var searchClear = document.getElementById('search-clear');
  var filterChips = document.getElementById('filter-chips');
  var noMatchEl = document.getElementById('no-match');

  // ---------- Are we inside the Android app? ----------
  var LN = null;    // native scheduled notifications
  var Prefs = null; // native key/value storage
  var AppSettings = null; // opens this app's notification settings in the phone (small native helper)
  try {
    if (window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' &&
        window.Capacitor.isNativePlatform() && typeof window.Capacitor.registerPlugin === 'function') {
      LN = window.Capacitor.registerPlugin('LocalNotifications');
      Prefs = window.Capacitor.registerPlugin('Preferences');
      try { AppSettings = window.Capacitor.registerPlugin('AppSettings'); } catch (e2) { AppSettings = null; }
    }
  } catch (e) {
    LN = null;
    Prefs = null;
    AppSettings = null;
  }
  var isNativeApp = !!LN;

  // ---------- Data ----------
  // Each task looks like:
  // { id, nid, text, description, done,
  //   date: 'YYYY-MM-DD' or ''   (empty = undated),
  //   slot: for undated tasks only: where it sits among the date groups.
  //         '^' = above everything, '$' = below everything, 'YYYY-MM-DD' = just above that date's group,
  //   color: 'green' | 'yellow' | 'red' | null,
  //   reminder: 'YYYY-MM-DDTHH:MM' or ''   (your local time),
  //   notified: true once its overdue alert (at the reminder time, or at midnight after its date) has been shown or skipped,
  //   repeat: '' (does not repeat) or 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'days:N' | 'weeks:N' (needs a date),
  //   series: id shared by every copy of a repeating task,
  //   order: number; tasks in the same list are shown in ascending order }
  var tasks = [];
  var needsMigrationSave = false;
  var renderedToday = '';
  var dragging = false;
  var sortables = [];
  var lastNotifyError = '';
  var saveWarningShown = false;
  var canSort = typeof Sortable !== 'undefined';
  var booted = false;
  var justAddedId = '';

  // The "new task" form keeps its choices here until you press Add.
  var draft = { date: '', reminder: '', color: null, repeat: '' };

  // ---------- Date and time helpers ----------
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function todayString() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  // Daily notices: how many unfinished tasks are due on a day, and the moments they are sent.
  function dayStart(dateStr) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
    return new Date(+m[1], +m[2] - 1, +m[3]).getTime();
  }
  function dayNumber(dateStr) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
    return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000);
  }
  function digestAt(dateStr, kind) { // kind: 'today' (morning of the day) | 'tomorrow' (evening before)
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
    var t = (kind === 'today' ? digestTimes.morning : digestTimes.evening).split(':');
    return kind === 'today'
      ? new Date(+m[1], +m[2] - 1, +m[3], +t[0], +t[1], 0).getTime()
      : new Date(+m[1], +m[2] - 1, +m[3] - 1, +t[0], +t[1], 0).getTime();
  }
  function openTasksOn(dateStr) {
    return tasks.filter(function (t) { return !t.done && t.date === dateStr; });
  }
  function digestText(dateStr, kind) {
    var list = openTasksOn(dateStr);
    if (!list.length) return null;
    var names = list.slice(0, 3).map(function (t) { return firstLine(t.text, 40); }).join(', ');
    if (list.length > 3) names += ' and ' + (list.length - 3) + ' more';
    return {
      count: list.length,
      title: list.length + (list.length === 1 ? ' task' : ' tasks') + (kind === 'today' ? ' due today' : ' due tomorrow'),
      body: names
    };
  }

  function isDateString(v) {
    if (typeof v !== 'string') return false;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (!m) return false;
    var y = +m[1], mo = +m[2], d = +m[3];
    var dt = new Date(y, mo - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
  }

  function isTimeString(v) {
    return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  }

  // Returns a clean 'YYYY-MM-DDTHH:MM' or '' if the value is not a real date and time.
  function normalizeReminder(v) {
    if (typeof v !== 'string') return '';
    var m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(v.trim());
    if (!m || !isDateString(m[1]) || !isTimeString(m[2])) return '';
    return m[1] + 'T' + m[2];
  }

  function datePart(reminder) { return reminder.slice(0, 10); }
  function timePart(reminder) { return reminder.slice(11, 16); }

  // Milliseconds for a local 'YYYY-MM-DDTHH:MM' (NaN if invalid).
  function reminderMs(reminder) {
    var r = normalizeReminder(reminder);
    if (!r) return NaN;
    return new Date(+r.slice(0, 4), +r.slice(5, 7) - 1, +r.slice(8, 10), +r.slice(11, 13), +r.slice(14, 16)).getTime();
  }

  // The moment a task becomes overdue: its reminder time if it has one, otherwise 12:00 am on the day after its date.
  // NaN when it has neither (an undated task with no reminder never becomes overdue).
  function deadlineMs(task) {
    if (task.reminder) return reminderMs(task.reminder);
    if (task.date) {
      var d = parseDateString(task.date);
      return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    }
    return NaN;
  }

  // The earliest time that can still be chosen: the next whole minute from now.
  function nextMinuteDate() { return new Date(Math.ceil((Date.now() + 1) / 60000) * 60000); }
  function localTimeString(d) { return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function localDateString(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }

  function parseDateString(v) {
    return new Date(+v.slice(0, 4), +v.slice(5, 7) - 1, +v.slice(8, 10));
  }

  // "6:30 PM" from "18:30"
  function formatTime12(t) {
    var h = +t.slice(0, 2);
    return ((h % 12) || 12) + ':' + t.slice(3, 5) + ' ' + (h >= 12 ? 'PM' : 'AM');
  }

  // "Wed, 22 Oct" (the year is added only when it is not this year)
  function formatDayShort(date) {
    var d = parseDateString(date);
    var options = { weekday: 'short', day: 'numeric', month: 'short' };
    if (d.getFullYear() !== new Date().getFullYear()) options.year = 'numeric';
    return d.toLocaleDateString([], options);
  }

  // What a task shows for its reminder.
  // Dated task, reminder on the task's own date: only the time ("6:30 PM").
  // Otherwise the date is shown too, because nothing else on screen tells you which day it is.
  function reminderLabel(item) {
    if (!item.reminder) return '';
    var time = formatTime12(timePart(item.reminder));
    if (item.date && datePart(item.reminder) === item.date) return time;
    return formatDayShort(datePart(item.reminder)) + ', ' + time;
  }

  // "Wed, 22 Oct" or "Wed, 22 Oct, 6:30 PM": when a task was due.
  function deadlineLabel(task) {
    if (task.reminder) return formatDayShort(datePart(task.reminder)) + ', ' + formatTime12(timePart(task.reminder));
    return task.date ? formatDayShort(task.date) : '';
  }

  function dayLabel(date) {
    var diff = Math.round((parseDateString(date) - parseDateString(renderedToday)) / 86400000);
    var full = formatDayShort(date);
    if (diff === 0) return { main: 'Today', sub: full };
    if (diff === 1) return { main: 'Tomorrow', sub: full };
    if (diff === -1) return { main: 'Yesterday', sub: full };
    return { main: full, sub: '' };
  }

  // Order of the date groups: today, then coming days (soonest first), then earlier days (most recent first).
  function compareDays(a, b) {
    if (a === b) return 0;
    function rank(d) { return d === renderedToday ? 0 : (d > renderedToday ? 1 : 2); }
    var ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 1) return a < b ? -1 : 1;
    return a < b ? 1 : -1;
  }

  // ---------- Repeating tasks ----------
  // A repeating task needs a date. Ticking it creates the next copy on its next date (today or later), so there is
  // always exactly one open copy. Every copy shares a `series` id.
  function normalizeRepeat(v) {
    if (typeof v !== 'string') return '';
    if (v === 'daily' || v === 'weekdays' || v === 'weekly' || v === 'monthly') return v;
    var m = /^(days|weeks):(\d{1,3})$/.exec(v);
    if (!m) return '';
    var n = +m[2];
    if (m[1] === 'days') return (n >= 2 && n <= 365) ? v : '';
    return (n >= 2 && n <= 52) ? v : '';
  }
  function repeatLabel(r) {
    if (r === 'daily') return 'Every day';
    if (r === 'weekdays') return 'Weekdays';
    if (r === 'weekly') return 'Every week';
    if (r === 'monthly') return 'Every month';
    var m = /^(days|weeks):(\d+)$/.exec(r || '');
    return m ? 'Every ' + m[2] + ' ' + m[1] : 'Repeat';
  }
  function nextRepeatDate(date, repeat) {
    var d = parseDateString(date);
    var y = d.getFullYear(), mo = d.getMonth(), day = d.getDate();
    var out;
    if (repeat === 'daily') out = new Date(y, mo, day + 1);
    else if (repeat === 'weekly') out = new Date(y, mo, day + 7);
    else if (repeat === 'weekdays') {
      out = new Date(y, mo, day + 1);
      while (out.getDay() === 0 || out.getDay() === 6) out.setDate(out.getDate() + 1);
    } else if (repeat === 'monthly') {
      var lastDay = new Date(y, mo + 2, 0).getDate(); // last day of next month: 31 Jan -> 28 Feb
      out = new Date(y, mo + 1, Math.min(day, lastDay));
    } else {
      var m = /^(days|weeks):(\d+)$/.exec(repeat || '');
      if (!m) return '';
      out = new Date(y, mo, day + (+m[2]) * (m[1] === 'weeks' ? 7 : 1));
    }
    return localDateString(out);
  }

  // ---------- Header: the app name ----------
  var heroDay = document.getElementById('hero-day');
  function updateHero() { fitHero(); }

  // Tapping the title plays a small animation. The letters are wrapped one by one; three effects take turns.
  if (heroDay) {
    var wordEl = heroDay.querySelector('.brand-word') || heroDay;
    var titleWord = wordEl.textContent;
    heroDay.setAttribute('aria-label', titleWord);
    wordEl.textContent = '';
    titleWord.split('').forEach(function (ch, i) {
      var s = document.createElement('span');
      s.className = 'ch';
      s.style.setProperty('--i', String(i));
      s.setAttribute('aria-hidden', 'true');
      s.textContent = ch;
      wordEl.appendChild(s);
    });
    var titleEffects = ['t-wave', 't-flip', 't-jelly'];
    var titleLast = -1;
    var titleTimer = null;
    var logoEffects = ['l-pop', 'l-spin', 'l-draw'];
    var logoLast = -1;
    function randomOther(n, last) { // a random index that is not the one used last time
      if (n < 2) return 0;
      var i = Math.floor(Math.random() * (n - 1));
      return i >= last && last >= 0 ? i + 1 : i;
    }
    var logoTimer = null;
    var logoEl = heroDay.querySelector('.brand-logo');
    function playLogo() {
      if (!logoEl || !motionAllowed()) return;
      logoEffects.forEach(function (c) { logoEl.classList.remove(c); });
      void logoEl.getBoundingClientRect(); // lets the same effect restart if you tap quickly
      logoLast = randomOther(logoEffects.length, logoLast);
      logoEl.classList.add(logoEffects[logoLast]);
      clearTimeout(logoTimer);
      logoTimer = setTimeout(function () { logoEffects.forEach(function (c) { logoEl.classList.remove(c); }); }, 1100);
    }
    // The logo and the name play one animation by themselves: when the app opens (after the opening screen) and each
    // time you come back from Settings.
    var introTimer = null;
    window.__playHeroIntro = function () {
      if (!motionAllowed()) return;
      titleEffects.forEach(function (c) { heroDay.classList.remove(c); });
      if (logoEl) logoEffects.forEach(function (c) { logoEl.classList.remove(c); });
      void heroDay.offsetWidth;
      heroDay.classList.add('t-wave');
      if (logoEl) logoEl.classList.add('l-pop');
      clearTimeout(introTimer);
      introTimer = setTimeout(function () {
        heroDay.classList.remove('t-wave');
        if (logoEl) logoEl.classList.remove('l-pop');
      }, 1200);
    };
    setTimeout(function () { if (currentPage === 0) window.__playHeroIntro(); }, 3000);
    heroDay.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('.brand-logo')) { playLogo(); return; }
      if (!motionAllowed()) return;
      titleEffects.forEach(function (c) { heroDay.classList.remove(c); });
      void heroDay.offsetWidth; // lets the same effect restart if you tap quickly
      titleLast = randomOther(titleEffects.length, titleLast);
      heroDay.classList.add(titleEffects[titleLast]);
      clearTimeout(titleTimer);
      titleTimer = setTimeout(function () { titleEffects.forEach(function (c) { heroDay.classList.remove(c); }); }, 1200);
    });
  }

  // The title is big. On narrow screens or with large system text, shrink it until it fits on one line.
  function fitHero() {
    if (!heroDay) return;
    heroDay.style.fontSize = '';
    var size = parseFloat(window.getComputedStyle(heroDay).fontSize) || 0;
    var guard = 0;
    while (size > 18 && heroDay.scrollWidth > heroDay.clientWidth + 1 && guard++ < 40) {
      size -= 2;
      heroDay.style.fontSize = size + 'px';
    }
  }
  window.addEventListener('resize', fitHero);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitHero, function () { /* ignore */ });

  // Motion is skipped when the phone asks for reduced motion (and in environments without matchMedia).
  function motionAllowed() {
    try {
      return !!(window.matchMedia && !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { return false; }
  }

  // ---------- Small helpers ----------
  function el(tag, className) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function capitalize(word) { return word.charAt(0).toUpperCase() + word.slice(1); }

  function errText(e) { return e && e.message ? e.message : String(e); }

  function makeId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function findTask(id) {
    for (var i = 0; i < tasks.length; i++) if (tasks[i].id === id) return tasks[i];
    return null;
  }

  function nextNid() {
    var max = 0;
    tasks.forEach(function (t) { if (t.nid > max) max = t.nid; });
    return max + 1;
  }

  function firstLine(text, max) {
    var line = String(text).split('\n')[0].trim();
    return line.length > max ? line.slice(0, max - 1) + '…' : line;
  }

  // ---------- Where tasks sit ----------
  // Dated tasks live in one group per date. Undated tasks are free to sit anywhere between
  // (or above or below) the date groups. The segments are the gaps around the date groups:
  // segment 0 is above the first group, segment N is below the last one.
  function datedKeys() {
    var seen = {};
    var keys = [];
    tasks.forEach(function (t) {
      if (t.date && !seen[t.date]) { seen[t.date] = true; keys.push(t.date); }
    });
    keys.sort(compareDays);
    return keys;
  }

  // Which segment an undated task currently belongs to. A task whose anchor date has no tasks
  // any more simply sits above the next date group that still exists.
  function segmentIndex(task, keys) {
    if (task.slot === '$') return keys.length;
    if (!isDateString(task.slot)) return 0;
    for (var k = 0; k < keys.length; k++) {
      if (compareDays(keys[k], task.slot) >= 0) return k;
    }
    return keys.length;
  }

  // The anchor to save for a task dropped into segment k.
  function slotForSegment(k, keys) {
    if (k <= 0) return '^';
    if (k >= keys.length) return '$';
    return keys[k];
  }

  // A new or moved task goes to the top of its group / segment.
  function topOrder(date, except) {
    var min = null;
    tasks.forEach(function (t) {
      if (t !== except && t.date === date && (min === null || t.order < min)) min = t.order;
    });
    return min === null ? 0 : min - 1;
  }

  function topOrderFloating(segment, except) {
    var keys = datedKeys();
    var min = null;
    tasks.forEach(function (t) {
      if (t === except || t.date !== '' || segmentIndex(t, keys) !== segment) return;
      if (min === null || t.order < min) min = t.order;
    });
    return min === null ? 0 : min - 1;
  }

  // Default order inside a day (or an "Anytime" list):
  //   1. tasks that have a reminder time come first, the nearest time at the top;
  //   2. then the colours: red, yellow, green, no colour (this also orders tasks with the same time).
  // It only decides where a task is PLACED when it is added, moved to another day, recoloured or given a new
  // time. The moment you drag a task in a list the list no longer matches the default, and from then on
  // nothing in that list is moved automatically: new tasks simply go to its top.
  var PRIORITY_RANK = { red: 0, yellow: 1, green: 2 };
  function priorityRank(task) {
    return task.color && PRIORITY_RANK.hasOwnProperty(task.color) ? PRIORITY_RANK[task.color] : 3;
  }
  function defaultCompare(a, b) {
    if (a.reminder && !b.reminder) return -1;
    if (!a.reminder && b.reminder) return 1;
    if (a.reminder && b.reminder && a.reminder !== b.reminder) return a.reminder < b.reminder ? -1 : 1;
    return priorityRank(a) - priorityRank(b);
  }
  // The tasks that share a list with this one (a day, or one "Anytime" list), in their shown order.
  function listmates(task, includeSelf) {
    var keys = datedKeys();
    var seg = task.date === '' ? segmentIndex(task, keys) : -1;
    return tasks.filter(function (t) {
      if (t === task) return !!includeSelf;
      return task.date ? t.date === task.date : (t.date === '' && segmentIndex(t, keys) === seg);
    }).sort(byOrder);
  }

  // A list counts as "arranged by you" only when you dragged something in it (the tasks in it are then marked `manual`).
  // Every other list always follows the default order: reminders first, then red, yellow, green, no colour.
  function isManualList(task) {
    return listmates(task, true).some(function (t) { return t.manual === true; });
  }
  function sortByDefault(list) {
    var decorated = list.map(function (t, i) { return { t: t, i: i }; });
    decorated.sort(function (x, y) { return defaultCompare(x.t, y.t) || (x.i - y.i); });
    return decorated.map(function (d) { return d.t; });
  }

  // mode 'place' (a new task, or one moved to another day): by the default order, or to the top of a list you
  //   have arranged yourself. mode 'adjust' (its colour or time changed): re-placed only if the list is not one
  //   you arranged yourself (wasAuto, worked out by the caller before changing anything).
  // Returns true if the task's position changed.
  function placeByPriority(task, mode, wasAuto) {
    if (mode === 'place') task.manual = false; // placed afresh: it carries no "arranged" mark from its old list
    var others = listmates(task, false);
    var beforeIndex = listmates(task, true).indexOf(task);
    var auto = typeof wasAuto === 'boolean' ? wasAuto : !others.some(function (t) { return t.manual === true; });
    if (!auto && mode === 'adjust') return false;
    var at = 0;
    if (auto) {
      at = others.length;
      for (var i = 0; i < others.length; i++) {
        if (defaultCompare(others[i], task) >= 0) { at = i; break; }
      }
    }
    others.splice(at, 0, task);
    if (auto) others = sortByDefault(others); // also tidies a list that an older version left out of order
    var afterIndex = others.indexOf(task);
    others.forEach(function (t, i) { t.order = i; });
    return beforeIndex !== afterIndex;
  }

  // Puts every list you have not arranged yourself into the default order (used when the app opens or data is loaded).
  function autoSortAll() {
    var keys = datedKeys();
    var groups = {};
    tasks.forEach(function (t) {
      var k = t.date ? 'd' + t.date : 's' + segmentIndex(t, keys);
      (groups[k] = groups[k] || []).push(t);
    });
    var changed = false;
    Object.keys(groups).forEach(function (k) {
      var list = groups[k].slice().sort(byOrder);
      if (list.some(function (t) { return t.manual === true; })) return;
      sortByDefault(list).forEach(function (t, i) { if (t.order !== i) { t.order = i; changed = true; } });
    });
    if (changed) needsMigrationSave = true;
  }

  // ---------- Saving and loading ----------
  // Turns saved or imported data into clean task objects. Older versions of the data
  // (no date, no order, no description, ...) are upgraded here without losing anything.
  function normalizeTasks(data) {
    var out = [];
    var seenIds = {};
    var seenNids = {};
    var maxNid = 0;

    data.forEach(function (t) {
      if (!t || typeof t.text !== 'string') return;
      var id = (typeof t.id === 'string' && t.id && !seenIds[t.id]) ? t.id : makeId();
      seenIds[id] = true;

      var nid = (typeof t.nid === 'number' && t.nid >= 1 && t.nid <= MAX_NID && Math.floor(t.nid) === t.nid && !seenNids[t.nid]) ? t.nid : 0;
      if (nid) { seenNids[nid] = true; if (nid > maxNid) maxNid = nid; }

      var date = isDateString(t.date) ? t.date : '';
      var reminder = normalizeReminder(t.reminder);
      var slot = '';
      if (!date) slot = (t.slot === '^' || t.slot === '$' || isDateString(t.slot)) ? t.slot : '^';
      var repeat = date ? normalizeRepeat(t.repeat) : ''; // a repeating task needs a date

      out.push({
        id: id,
        nid: nid,
        text: t.text,
        description: typeof t.description === 'string' ? t.description.slice(0, DESC_MAX) : '',
        done: t.done === true,
        date: date,
        slot: slot,
        color: COLORS.indexOf(t.color) !== -1 ? t.color : null,
        reminder: reminder,
        repeat: repeat,
        series: (typeof t.series === 'string' && t.series) ? t.series.slice(0, 40) : (repeat ? id : ''),
        notified: (reminder || date) ? t.notified === true : false,
        // Older tasks had no "order": use their saved position so the order you saw is kept.
        order: (typeof t.order === 'number' && isFinite(t.order)) ? t.order : out.length,
        manual: t.manual === true // true on the tasks of a list you arranged by dragging
      });
    });

    out.forEach(function (t) { if (!t.nid) t.nid = ++maxNid; });
    return out;
  }

  function loadTasks() {
    var raw = null;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch (e) { return []; }
    if (!raw) return [];

    var data;
    try {
      data = JSON.parse(raw);
    } catch (e) {
      // Unreadable data: keep a copy instead of overwriting it, and start empty.
      try { localStorage.setItem(BACKUP_KEY, raw); } catch (e2) { /* ignore */ }
      return [];
    }
    if (!Array.isArray(data)) return [];
    needsMigrationSave = true;
    return normalizeTasks(data);
  }

  function saveTasks() {
    var json;
    try {
      json = JSON.stringify(tasks);
      localStorage.setItem(STORAGE_KEY, json);
    } catch (e) {
      if (!saveWarningShown) {
        saveWarningShown = true;
        addBanner({ tone: 'error', key: 'storage', title: 'Tasks are not being saved', text: 'Your browser blocked saving, so tasks will be lost when you close this page.' });
      }
      return false;
    }
    // Android app: keep a second copy in native storage, and keep the phone's alarms in step.
    if (Prefs) {
      try { Prefs.set({ key: STORAGE_KEY, value: json }).catch(function () { /* the copy in localStorage is still there */ }); } catch (e) { /* ignore */ }
    }
    scheduleNativeSync();
    return true;
  }

  // ---------- In-app messages ----------
  // Two kinds. A BANNER stays at the top until it is dismissed (overdue tasks, the daily notices, problems, the
  // update, the notification help). A TOAST is a short message about something you just did (a date that is not
  // allowed, a reminder that was removed): it appears at the bottom of the screen, where you are looking, and fades.
  var ICONS = {
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5h.01"/>',
    bell: '<path d="M6 16v-5a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    bellOff: '<path d="M6 16v-5a6 6 0 0 1 .8-3M9.5 4.7A6 6 0 0 1 18 11v5l1.5 2H8"/><path d="M10 20.5a2 2 0 0 0 4 0M4 4l16 16"/>',
    download: '<path d="M12 4v11m0 0l-4-4m4 4l4-4M5 19.5h14"/>',
    close: '<path d="M7 7l10 10M17 7L7 17"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>'
  };
  function icon(name) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = ICONS[name] || ICONS.alert;
    return svg;
  }

  // ---------- Voice typing for descriptions ----------
  // A "Speak" button that only appears while a description box is open. On Android it opens the phone's own
  // speech screen (no extra permission) and puts what you said into the box. On the web it uses the browser's
  // speech recognition when the browser has it; otherwise the button is simply not shown.
  var WebSpeech = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  function voiceAvailable() {
    if (isNativeApp) return !!(AppSettings && typeof AppSettings.listen === 'function');
    return !!WebSpeech;
  }

  // A listening session. hooks: { state(name), level(0..1), partial(text) }.
  // Returns { done: Promise<{ text, cancelled }>, stop(), cancel() }. "stop" ends recording and returns what was heard.
  function startNativeListening(hooks) {
    var handles = [];
    var gone = false;
    var cancelled = false;
    function on(name, fn) {
      try {
        var p = AppSettings.addListener(name, fn);
        if (p && typeof p.then === 'function') {
          p.then(function (h) { if (gone) { try { h.remove(); } catch (e) { /* ignore */ } } else { handles.push(h); } }, function () { /* no live updates then */ });
        } else if (p && typeof p.remove === 'function') { handles.push(p); }
      } catch (e) { /* the page still gets the final text */ }
    }
    function release() {
      gone = true;
      handles.forEach(function (h) { try { h.remove(); } catch (e) { /* ignore */ } });
      handles = [];
    }
    on('speechState', function (e) { hooks.state(e && e.state); });
    on('speechLevel', function (e) { hooks.level(e && typeof e.level === 'number' ? e.level : 0); });
    on('speechPartial', function (e) { hooks.partial((e && e.text) || ''); });
    var done = Promise.resolve().then(function () { return AppSettings.listen(); }).catch(function (err) {
      var m = String((err && err.message) || err || '');
      // Microphone refused, or no recogniser inside the app: use the phone's own voice screen instead (needs no permission).
      if (/permission_denied|no_recognizer/.test(m) && typeof AppSettings.listenSystem === 'function') {
        hooks.state('system');
        return AppSettings.listenSystem();
      }
      throw err;
    }).then(function (r) {
      release();
      return { text: r && typeof r.text === 'string' ? r.text : '', cancelled: cancelled || !!(r && r.cancelled) };
    }, function (err) { release(); throw err; });
    return {
      done: done,
      stop: function () { try { var p = AppSettings.stopListening(); if (p && p.catch) p.catch(function () { /* ignore */ }); } catch (e) { /* ignore */ } },
      cancel: function () { cancelled = true; try { var p = AppSettings.cancelListening(); if (p && p.catch) p.catch(function () { /* ignore */ }); } catch (e) { /* ignore */ } }
    };
  }

  function startWebListening(hooks) {
    var rec = null;
    var heard = '';
    var cancelled = false;
    var resolveFn;
    var rejectFn;
    var done = new Promise(function (res, rej) { resolveFn = res; rejectFn = rej; });
    try {
      rec = new WebSpeech();
      rec.lang = navigator.language || 'en-US';
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.onstart = function () { hooks.state('listening'); };
      rec.onspeechstart = function () { hooks.state('hearing'); };
      rec.onresult = function (e) {
        var t = '';
        try { for (var i = 0; i < e.results.length; i++) t += e.results[i][0].transcript; } catch (err) { t = heard; }
        heard = t;
        hooks.partial(t);
      };
      rec.onerror = function (e) {
        var code = (e && e.error) || 'error';
        if (code === 'no-speech' || code === 'aborted') return;
        rejectFn(new Error(code));
      };
      rec.onend = function () { resolveFn({ text: cancelled ? '' : heard, cancelled: cancelled }); };
      rec.start();
    } catch (err) { rejectFn(err); }
    return {
      done: done,
      stop: function () { try { rec.stop(); } catch (e) { /* ignore */ } },
      cancel: function () { cancelled = true; try { rec.abort(); } catch (e) { /* ignore */ } }
    };
  }

  // The "Listening" screen, drawn by the app itself so it matches the rest of the page.
  var voiceUi = null;
  var voiceBusy = false;
  function voiceSheet() {
    if (voiceUi) return voiceUi;
    var root = el('div', 'voice-root');
    root.hidden = true;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Voice typing');
    var back = el('div', 'voice-backdrop');
    var card = el('div', 'voice-card');
    var grab = el('div', 'sheet-grab');
    var orbWrap = el('div', 'voice-orb-wrap');
    var ring = el('span', 'voice-ring');
    var orb = el('span', 'voice-orb');
    orb.appendChild(icon('mic'));
    orbWrap.appendChild(ring);
    orbWrap.appendChild(orb);
    var status = el('p', 'voice-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    var heard = el('p', 'voice-heard');
    var actions = el('div', 'voice-actions');
    var cancel = el('button', 'voice-cancel');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    var done = el('button', 'voice-done');
    done.type = 'button';
    done.textContent = 'Done';
    actions.appendChild(cancel);
    actions.appendChild(done);
    [grab, orbWrap, status, heard, actions].forEach(function (n) { card.appendChild(n); });
    root.appendChild(back);
    root.appendChild(card);
    document.body.appendChild(root);
    voiceUi = { root: root, back: back, orb: orbWrap, status: status, heard: heard, cancel: cancel, done: done };
    return voiceUi;
  }

  var VOICE_STATUS = {
    ready: 'Getting ready…',
    listening: 'Listening… go ahead and speak.',
    hearing: 'Listening…',
    working: 'One moment…',
    system: 'Opening the phone’s voice screen…'
  };
  var VOICE_HINT = 'Your words appear here as you speak.';

  function runVoiceTyping(area, micBtn, what) {
    if (voiceBusy) return;
    voiceBusy = true;
    var ui = voiceSheet();
    var lastPartial = '';
    var closed = false;
    var stopTimer = 0;
    var session = null;

    function setStatus(key) { ui.status.textContent = VOICE_STATUS[key] || VOICE_STATUS.hearing; ui.root.classList.toggle('is-hearing', key === 'hearing'); }
    function setHeard(text) {
      ui.heard.textContent = text || VOICE_HINT;
      ui.heard.classList.toggle('is-empty', !text);
    }
    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(stopTimer);
      ui.root.hidden = true;
      document.body.classList.remove('voice-open');
      ui.root.removeEventListener('keydown', onKey);
      ui.done.onclick = null;
      ui.cancel.onclick = null;
      ui.back.onclick = null;
      voiceBusy = false;
      try { micBtn.focus(); } catch (e) { /* ignore */ }
    }
    function finish(text) {
      close();
      text = String(text || '').trim();
      if (!text) { toast('I did not hear anything. Tap the microphone and try again.', 'info'); return; }
      var r = insertSpoken(area, text);
      if (r === 'full') toast('The box is full, so the rest was left out.', 'info');
    }
    function abandon() {
      var s = session;
      close();
      if (s) s.cancel();
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); abandon(); }
      else if (e.key === 'Tab') {
        // keep the focus on the two buttons while the screen is open
        var first = ui.cancel;
        var last = ui.done;
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    }

    setStatus('ready');
    setHeard('');
    ui.orb.style.setProperty('--lvl', '0');
    ui.done.disabled = false;
    ui.root.hidden = false;
    document.body.classList.add('voice-open');
    ui.root.addEventListener('keydown', onKey);
    ui.cancel.onclick = abandon;
    ui.back.onclick = abandon;
    micBtn.setAttribute('aria-busy', 'true');

    session = (isNativeApp ? startNativeListening : startWebListening)({
      state: function (s) { if (!closed) setStatus(s); },
      level: function (l) { if (!closed) ui.orb.style.setProperty('--lvl', String(Math.max(0, Math.min(1, l || 0)))); },
      partial: function (t) { if (closed) return; lastPartial = t; setHeard(t); }
    });
    ui.done.onclick = function () {
      ui.done.disabled = true;
      setStatus('working');
      session.stop();
      // if the phone never answers, use what was heard so far
      stopTimer = setTimeout(function () { if (!closed) finish(lastPartial); }, 6000);
    };
    try { ui.done.focus(); } catch (e) { /* ignore */ }

    session.done.then(function (r) {
      micBtn.removeAttribute('aria-busy');
      if (closed) return;
      if (r.cancelled) { close(); return; }
      finish(r.text || lastPartial);
    }, function (err) {
      micBtn.removeAttribute('aria-busy');
      if (closed) return;
      close();
      toast(voiceErrorText(err), 'warn');
    });
  }

  // Puts spoken text into a description box at the cursor (or over the selection), with sensible spacing, keeping to the
  // length limit. Returns true when something was added.
  function insertSpoken(area, text) {
    text = String(text || '').replace(/\s+/g, ' ').trim();
    if (!text) return false;
    var v = area.value;
    var start = typeof area.selectionStart === 'number' ? area.selectionStart : v.length;
    var end = typeof area.selectionEnd === 'number' ? area.selectionEnd : start;
    if (start > end) { var swap = start; start = end; end = swap; }
    var before = v.slice(0, start);
    var after = v.slice(end);
    if (before && !/\s$/.test(before)) text = ' ' + text;
    if (after && !/^\s/.test(after)) text += ' ';
    var limit = area.maxLength > 0 ? area.maxLength : DESC_MAX;
    var room = limit - before.length - after.length;
    var full = false;
    if (room <= 0) return 'full';
    if (text.length > room) { text = text.slice(0, room); full = true; }
    area.value = before + text + after;
    var caret = before.length + text.length;
    try { area.setSelectionRange(caret, caret); } catch (e) { /* not needed */ }
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return full ? 'full' : true;
  }

  function voiceErrorText(err) {
    var m = String((err && err.message) || err || '');
    if (/network/i.test(m)) return 'Voice typing needs an internet connection right now.';
    if (/busy/i.test(m)) return 'Voice typing is busy. Try again in a moment.';
    if (/audio|audio-capture/i.test(m)) return 'The microphone could not be used. Check that no other app is using it.';
    if (/no_speech_service|no_recognizer|service-not-allowed|not-allowed|permission/i.test(m)) return 'Voice typing is not available here. Check that the phone’s speech service and microphone are allowed.';
    return 'Voice typing did not work. Try again.';
  }

  // Returns the Speak button for a description box, or null when this device cannot do voice typing.
  // what: the words for the screen reader ('the description', 'the task'); compact: icon only (used beside the task box).
  function makeMicButton(area, what, compact) {
    if (!voiceAvailable()) return null;
    var b = el('button', 'mic-btn' + (compact ? ' is-compact' : ''));
    b.type = 'button';
    b.setAttribute('aria-label', 'Speak ' + what);
    b.title = 'Speak instead of typing';
    var label = el('span', 'mic-label');
    label.textContent = 'Speak';
    b.appendChild(icon('mic'));
    b.appendChild(label);
    b.addEventListener('click', function () { runVoiceTyping(area, b, what); });
    return b;
  }

  var MAX_VISIBLE_BANNERS = 3;
  var bannersExpanded = false;

  function bannerList() {
    return Array.prototype.filter.call(remindersEl.children, function (n) { return n.classList.contains('banner'); });
  }

  // Keeps the stack tidy: at most three show, the rest fold behind "Show N more", and "Clear all" appears
  // when there is more than one.
  function tidyBanners() {
    var oldBar = remindersEl.querySelector('.banner-bar');
    if (oldBar) oldBar.remove();
    var list = bannerList();
    if (list.length <= MAX_VISIBLE_BANNERS) bannersExpanded = false;
    list.forEach(function (b, i) { b.hidden = !bannersExpanded && i >= MAX_VISIBLE_BANNERS; });
    if (list.length < 2) return;
    var bar = el('div', 'banner-bar');
    if (list.length > MAX_VISIBLE_BANNERS) {
      var more = el('button', 'banner-more');
      more.type = 'button';
      more.textContent = bannersExpanded ? 'Show less' : 'Show ' + (list.length - MAX_VISIBLE_BANNERS) + ' more';
      more.setAttribute('aria-expanded', bannersExpanded ? 'true' : 'false');
      more.addEventListener('click', function () { bannersExpanded = !bannersExpanded; tidyBanners(); });
      bar.appendChild(more);
    }
    var clear = el('button', 'banner-clear');
    clear.type = 'button';
    clear.textContent = 'Clear all';
    clear.addEventListener('click', function () {
      bannerList().forEach(function (b) { b.remove(); });
      bannersExpanded = false;
      tidyBanners();
    });
    bar.appendChild(clear);
    remindersEl.appendChild(bar);
  }

  function dropBanner(box) {
    if (box && box.parentNode) box.parentNode.removeChild(box);
    tidyBanners();
  }

  // opts: { tone: 'overdue' | 'info' | 'warn' | 'error' | 'update', title, text, icon, key, first, dismissible (default true),
  //         actions: [{ label, primary, node }] }. A message with the same key replaces the earlier copy.
  function addBanner(opts) {
    var old = null;
    bannerList().forEach(function (b) { if (opts.key && b.dataset.key === opts.key) old = b; });
    if (old) old.remove();
    var tone = opts.tone || 'info';
    var box = el('div', 'banner tone-' + tone);
    if (opts.key) box.dataset.key = opts.key;
    if (opts.id) box.id = opts.id;
    var badge = el('span', 'banner-icon');
    badge.appendChild(icon(opts.icon || (tone === 'info' ? 'bell' : tone === 'update' ? 'download' : 'alert')));
    var body = el('div', 'banner-body');
    var title = el('strong', 'banner-title');
    title.textContent = opts.title;
    body.appendChild(title);
    var text = el('span', 'banner-text');
    text.textContent = opts.text || '';
    if (opts.text) body.appendChild(text);
    box.appendChild(badge);
    box.appendChild(body);
    if (opts.dismissible !== false) {
      var x = el('button', 'banner-x');
      x.type = 'button';
      x.setAttribute('aria-label', 'Dismiss');
      x.appendChild(icon('close'));
      x.addEventListener('click', function () { dropBanner(box); });
      box.appendChild(x);
    }
    if (opts.actions && opts.actions.length) {
      var row = el('span', 'banner-actions');
      opts.actions.forEach(function (a) { row.appendChild(a); });
      box.appendChild(row);
    }
    if (opts.first) remindersEl.insertBefore(box, remindersEl.firstChild);
    else remindersEl.appendChild(box);
    tidyBanners();
    return box;
  }

  function bannerButton(label, primary, onClick) {
    var b = el('button', primary ? 'banner-btn is-primary' : 'banner-btn');
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }

  var toastEl = null, toastTimer = null;
  function hideToast() { if (toastEl) toastEl.classList.remove('is-in'); }
  function toast(message, tone, extra) {
    if (!toastEl) {
      toastEl = el('div', 'toast');
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      toastEl.addEventListener('click', hideToast);
      document.body.appendChild(toastEl);
    }
    clearTimeout(toastTimer);
    toastEl.className = 'toast tone-' + (tone || 'warn');
    toastEl.textContent = '';
    var badge = el('span', 'toast-icon');
    badge.appendChild(icon('alert'));
    var span = el('span', 'toast-text');
    span.textContent = message;
    toastEl.appendChild(badge);
    toastEl.appendChild(span);
    if (extra && extra.label && typeof extra.onAction === 'function') {
      var act = el('button', 'toast-action');
      act.type = 'button';
      act.textContent = extra.label;
      act.addEventListener('click', function (e) {
        e.stopPropagation();
        hideToast();
        extra.onAction();
      });
      toastEl.appendChild(act);
    }
    void toastEl.offsetWidth; // restart the entrance animation when a new message replaces an old one
    toastEl.classList.add('is-in');
    toastTimer = setTimeout(hideToast, (extra && extra.ms) || 4500);
  }

  // "Task deleted. [Undo]": the button stays for a few seconds. Only the newest message can be undone.
  function offerUndo(message, undo) {
    toast(message, 'info', { label: 'Undo', onAction: undo, ms: UNDO_MS });
  }

  // ---------- Priority color picker ----------
  // Three dots. Click a dot to choose it; click the chosen dot again to clear it.
  function makeColorPicker(selected, onPick) {
    var box = el('span', 'colors');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Priority color');

    var buttons = COLORS.map(function (color) {
      var b = el('button', 'dot dot-' + color);
      b.type = 'button';
      b.title = capitalize(color);
      b.setAttribute('aria-label', capitalize(color));
      b.addEventListener('click', function () {
        selected = (selected === color) ? null : color;
        paint();
        onPick(selected);
      });
      box.appendChild(b);
      return b;
    });

    function paint() {
      buttons.forEach(function (b, i) {
        var on = COLORS[i] === selected;
        b.classList.toggle('selected', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }

    box.reset = function () { selected = null; paint(); };
    paint();
    return box;
  }

  // ---------- Date and time pickers (in-app sheets) ----------
  // Tapping "Add date" or "Add reminder" opens a bottom sheet drawn by the app itself, so it follows the
  // light/dark theme and the app's animations (the phone's own dialog cannot be styled). The pill still owns a
  // hidden <input> that holds the value, so everything downstream works exactly as before.
  var picker = (function () {
    var root = null, sheet = null, body = null;
    var isOpen = false, closeTimer = null, pushed = false, ignorePop = false, opener = null, closeCb = null;

    function calmMotion() { return !motionAllowed(); }

    function build() {
      root = el('div', 'sheet-root');
      root.hidden = true;
      var backdrop = el('div', 'sheet-backdrop');
      sheet = el('div', 'sheet');
      sheet.setAttribute('role', 'dialog');
      sheet.setAttribute('aria-modal', 'true');
      body = el('div', 'sheet-body');
      sheet.appendChild(el('div', 'sheet-grab'));
      sheet.appendChild(body);
      root.appendChild(backdrop);
      root.appendChild(sheet);
      document.body.appendChild(root);
      backdrop.addEventListener('click', close);
      document.addEventListener('keydown', function (e) { if (isOpen && e.key === 'Escape') close(); });
      // The phone's back button closes the sheet instead of leaving the app.
      window.addEventListener('popstate', function () {
        if (ignorePop) { ignorePop = false; return; }
        if (isOpen) { pushed = false; hide(); }
      });
    }

    function hide() {
      if (!isOpen) return;
      isOpen = false;
      root.classList.remove('open');
      clearTimeout(closeTimer);
      closeTimer = setTimeout(function () { root.hidden = true; body.textContent = ''; }, calmMotion() ? 0 : 320);
      var back = opener;
      opener = null;
      if (back && back.focus && document.contains(back)) { try { back.focus(); } catch (e) { /* ignore */ } }
      var cb = closeCb;
      closeCb = null;
      if (cb) { try { cb(); } catch (e) { /* ignore */ } }
    }

    function close() {
      if (!isOpen) return;
      hide();
      if (pushed) {
        pushed = false;
        ignorePop = true;
        setTimeout(function () { ignorePop = false; }, 600);
        try { history.back(); } catch (e) { ignorePop = false; }
      }
    }

    function show(opts, render) {
      if (!root) build();
      clearTimeout(closeTimer);
      root.classList.toggle('is-alert', opts.kind === 'alert');
      sheet.setAttribute('role', opts.kind === 'alert' ? 'alertdialog' : 'dialog');
      closeCb = typeof opts.onClose === 'function' ? opts.onClose : null;
      opener = document.activeElement;
      body.textContent = '';
      var title = el('h2', 'sheet-title');
      title.textContent = opts.title;
      body.appendChild(title);
      if (opts.sub) {
        var sub = el('p', 'sheet-sub');
        sub.textContent = opts.sub;
        body.appendChild(sub);
      }
      var afterShown = render(body);
      root.hidden = false;
      void root.offsetWidth; // so the slide-in animation runs from the closed position
      root.classList.add('open');
      if (!isOpen && !pushed) {
        try { history.pushState({ sheet: 1 }, ''); pushed = true; } catch (e) { pushed = false; }
      }
      isOpen = true;
      if (typeof afterShown === 'function') afterShown();
      var first = body.querySelector('.sheet-chip.is-selected, .cal-day.is-selected, .cal-day.is-today, .tp-seg.is-selected, button:not([disabled])');
      if (first && first.focus) { try { first.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
    }

    function button(cls, text, onClick) {
      var b = el('button', cls);
      b.type = 'button';
      b.textContent = text;
      b.addEventListener('click', onClick);
      return b;
    }

    // ----- calendar -----
    var MONTH_FMT = { month: 'long', year: 'numeric' };
    function addDays(dateStr, n) {
      var d = parseDateString(dateStr);
      d.setDate(d.getDate() + n);
      return localDateString(d);
    }

    function openDate(opts) {
      show(opts, function (box) {
        var today = todayString();
        var min = opts.min || '';
        var selected = isDateString(opts.value) ? opts.value : '';
        var base = (selected && selected >= today) ? selected : today;
        var viewY = +base.slice(0, 4), viewM = +base.slice(5, 7) - 1;

        function choose(date, btn) {
          if (min && date < min) return;
          if (btn) btn.classList.add('is-picked');
          var done = function () { close(); opts.onPick(date); };
          if (calmMotion()) done(); else setTimeout(done, 170);
        }

        var chips = el('div', 'sheet-chips');
        [['Today', today], ['Tomorrow', addDays(today, 1)]].forEach(function (c) {
          var b = button('sheet-chip' + (selected === c[1] ? ' is-selected' : ''), c[0], function () { choose(c[1], b); });
          chips.appendChild(b);
        });
        box.appendChild(chips);

        var head = el('div', 'cal-head');
        var prev = button('cal-nav cal-prev', '', function () { viewM--; if (viewM < 0) { viewM = 11; viewY--; } paint(true); });
        prev.setAttribute('aria-label', 'Previous month');
        var label = el('div', 'cal-month');
        label.setAttribute('aria-live', 'polite');
        var next = button('cal-nav cal-next', '', function () { viewM++; if (viewM > 11) { viewM = 0; viewY++; } paint(true); });
        next.setAttribute('aria-label', 'Next month');
        head.appendChild(prev); head.appendChild(label); head.appendChild(next);
        box.appendChild(head);

        var dow = el('div', 'cal-dow');
        ['S', 'M', 'T', 'W', 'T', 'F', 'S'].forEach(function (d) { var s = el('span'); s.textContent = d; dow.appendChild(s); });
        box.appendChild(dow);
        var grid = el('div', 'cal-grid');
        box.appendChild(grid);

        function paint(animate) {
          label.textContent = new Date(viewY, viewM, 1).toLocaleDateString('en-GB', MONTH_FMT);
          var minYM = min ? +min.slice(0, 4) * 12 + (+min.slice(5, 7) - 1) : -1;
          prev.disabled = minYM >= 0 && viewY * 12 + viewM <= minYM;
          grid.textContent = '';
          var first = new Date(viewY, viewM, 1).getDay();
          var count = new Date(viewY, viewM + 1, 0).getDate();
          for (var i = 0; i < first; i++) grid.appendChild(el('span', 'cal-blank'));
          for (var day = 1; day <= count; day++) {
            var ds = viewY + '-' + pad2(viewM + 1) + '-' + pad2(day);
            var b = el('button', 'cal-day' + (ds === today ? ' is-today' : '') + (ds === selected ? ' is-selected' : ''));
            b.type = 'button';
            b.textContent = String(day);
            b.dataset.date = ds;
            b.setAttribute('aria-label', formatDayShort(ds));
            if (ds === selected) b.setAttribute('aria-pressed', 'true');
            if (min && ds < min) b.disabled = true;
            else (function (date, btn) { btn.addEventListener('click', function () { choose(date, btn); }); })(ds, b);
            grid.appendChild(b);
          }
          if (animate && !calmMotion()) {
            grid.classList.remove('swap');
            void grid.offsetWidth;
            grid.classList.add('swap');
          }
        }
        paint(false);

        var actions = el('div', 'sheet-actions');
        if (selected && opts.onClear) actions.appendChild(button('sheet-btn sheet-btn-danger', 'Clear', function () { close(); opts.onClear(); }));
        var spacer = el('span', 'sheet-spacer');
        actions.appendChild(spacer);
        actions.appendChild(button('sheet-btn', 'Close', close));
        box.appendChild(actions);
      });
    }

    // ----- time -----
    // Two rollers (hour, minute) that you spin with a finger, and an AM / PM choice.
    var WHEEL_ITEM = 54; // px, must match .wheel-item in the stylesheet

    function makeWheel(labels, start, ariaLabel, onChange) {
      var wheel = el('div', 'wheel');
      wheel.setAttribute('role', 'listbox');
      wheel.setAttribute('aria-label', ariaLabel);
      wheel.tabIndex = 0;
      var index = start;
      var items = labels.map(function (text, i) {
        var it = el('div', 'wheel-item');
        it.setAttribute('role', 'option');
        it.textContent = text;
        it.addEventListener('click', function () { choose(i, true); });
        wheel.appendChild(it);
        return it;
      });
      function paint() {
        items.forEach(function (it, i) {
          it.classList.toggle('is-selected', i === index);
          it.setAttribute('aria-selected', i === index ? 'true' : 'false');
        });
      }
      function scrollTo(i, smooth) {
        var top = i * WHEEL_ITEM;
        try {
          if (smooth && typeof wheel.scrollTo === 'function' && motionAllowed()) wheel.scrollTo({ top: top, behavior: 'smooth' });
          else wheel.scrollTop = top;
        } catch (e) { wheel.scrollTop = top; }
      }
      function choose(i, scroll) {
        i = Math.max(0, Math.min(labels.length - 1, i));
        var changed = i !== index;
        index = i;
        paint();
        if (scroll) scrollTo(i, true);
        if (changed) onChange(i);
      }
      // Spinning the roller: the item resting in the middle is the chosen one.
      wheel.addEventListener('scroll', function () {
        var i = Math.round(wheel.scrollTop / WHEEL_ITEM);
        i = Math.max(0, Math.min(labels.length - 1, i));
        if (i !== index) { index = i; paint(); onChange(i); }
      });
      wheel.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown') { e.preventDefault(); choose(index + 1, true); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); choose(index - 1, true); }
      });
      paint();
      return { el: wheel, get: function () { return index; }, place: function () { scrollTo(index, false); } };
    }

    function openTime(opts) {
      show(opts, function (box) {
        var min = opts.min || '';
        var h = 9, m = 0, pm = false;
        if (isTimeString(opts.value)) {
          var h24 = +opts.value.slice(0, 2);
          pm = h24 >= 12; h = (h24 % 12) || 12; m = +opts.value.slice(3, 5);
        } else {
          var d = new Date(Date.now() + 30 * 60000);       // a sensible start: about half an hour from now
          d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0);
          var hh = d.getHours();
          pm = hh >= 12; h = (hh % 12) || 12; m = d.getMinutes();
        }
        function value24() { return pad2((h % 12) + (pm ? 12 : 0)) + ':' + pad2(m); }

        var roller = el('div', 'tp-roller');
        var hourLabels = [], minuteLabels = [];
        for (var i = 1; i <= 12; i++) hourLabels.push(String(i));
        for (var k = 0; k < 60; k++) minuteLabels.push(pad2(k));
        var hourWheel = makeWheel(hourLabels, h - 1, 'Hour', function (idx) { h = idx + 1; paint(); });
        var minuteWheel = makeWheel(minuteLabels, m, 'Minute', function (idx) { m = idx; paint(); });
        hourWheel.el.classList.add('wheel-hour');
        minuteWheel.el.classList.add('wheel-minute');
        var colon = el('span', 'tp-colon');
        colon.textContent = ':';
        var seg = el('div', 'tp-ampm');
        var am = button('tp-seg', 'AM', function () { pm = false; paint(); });
        var pmBtn = button('tp-seg', 'PM', function () { pm = true; paint(); });
        seg.appendChild(am); seg.appendChild(pmBtn);
        var wheels = el('div', 'tp-wheels');
        wheels.appendChild(hourWheel.el);
        wheels.appendChild(colon);
        wheels.appendChild(minuteWheel.el);
        roller.appendChild(wheels);
        roller.appendChild(seg);
        box.appendChild(roller);

        var hint = el('p', 'tp-hint');
        hint.setAttribute('aria-live', 'polite');
        box.appendChild(hint);

        var actions = el('div', 'sheet-actions');
        if (isTimeString(opts.value) && opts.onClear) actions.appendChild(button('sheet-btn sheet-btn-danger', 'Clear', function () { close(); opts.onClear(); }));
        actions.appendChild(el('span', 'sheet-spacer'));
        actions.appendChild(button('sheet-btn', 'Cancel', close));
        var set = button('sheet-btn sheet-btn-primary', 'Set', function () {
          var v = value24();
          if (min && v < min) return;
          close();
          opts.onPick(v);
        });
        actions.appendChild(set);
        box.appendChild(actions);

        function paint() {
          am.classList.toggle('is-selected', !pm); pmBtn.classList.toggle('is-selected', pm);
          am.setAttribute('aria-pressed', pm ? 'false' : 'true'); pmBtn.setAttribute('aria-pressed', pm ? 'true' : 'false');
          var bad = !!min && value24() < min;
          set.disabled = bad;
          hint.textContent = bad ? 'That time has already passed. Pick one that is still ahead.' : '';
          hint.classList.toggle('is-bad', bad);
        }
        paint();
        // The rollers can only be positioned once the sheet is on screen.
        return function afterShown() { hourWheel.place(); minuteWheel.place(); };
      });
    }

    // ----- repeat -----
    function openRepeat(opts) {
      show(opts, function (box) {
        var cur = normalizeRepeat(opts.value);
        var custom = /^(days|weeks):/.test(cur);
        var list = el('div', 'sheet-list');
        [['', 'Does not repeat'], ['daily', 'Every day'], ['weekdays', 'Weekdays (Mon to Fri)'], ['weekly', 'Every week'], ['monthly', 'Every month']].forEach(function (o) {
          var b = button('sheet-option' + (cur === o[0] ? ' is-selected' : ''), o[1], function () { close(); opts.onPick(o[0]); });
          b.setAttribute('aria-pressed', cur === o[0] ? 'true' : 'false');
          list.appendChild(b);
        });
        var customBtn = button('sheet-option' + (custom ? ' is-selected' : ''), custom ? repeatLabel(cur) + ' (change)' : 'Custom\u2026', function () {
          list.hidden = true;
          panel.hidden = false;
          var f = panel.querySelector('button'); if (f && f.focus) { try { f.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
        });
        customBtn.setAttribute('aria-pressed', custom ? 'true' : 'false');
        list.appendChild(customBtn);
        box.appendChild(list);

        // Custom: every N days or weeks.
        var n = 2, unit = 'days';
        var cm = /^(days|weeks):(\d+)$/.exec(cur);
        if (cm) { unit = cm[1]; n = +cm[2]; }
        var panel = el('div', 'rep-custom');
        panel.hidden = true;
        var row = el('div', 'rep-row');
        var every = el('span', 'rep-every'); every.textContent = 'Every';
        var minus = button('rep-step', '\u2212', function () { n = Math.max(1, n - 1); paint(); });
        minus.setAttribute('aria-label', 'One less');
        var num = el('span', 'rep-num'); num.setAttribute('aria-live', 'polite');
        var plus = button('rep-step', '+', function () { n = Math.min(unit === 'weeks' ? 52 : 365, n + 1); paint(); });
        plus.setAttribute('aria-label', 'One more');
        row.appendChild(every); row.appendChild(minus); row.appendChild(num); row.appendChild(plus);
        var seg = el('div', 'tp-ampm rep-unit');
        var dBtn = button('tp-seg', 'Days', function () { unit = 'days'; paint(); });
        var wBtn = button('tp-seg', 'Weeks', function () { unit = 'weeks'; n = Math.min(n, 52); paint(); });
        seg.appendChild(dBtn); seg.appendChild(wBtn);
        panel.appendChild(row); panel.appendChild(seg);
        var acts = el('div', 'sheet-actions');
        acts.appendChild(el('span', 'sheet-spacer'));
        acts.appendChild(button('sheet-btn', 'Back', function () { panel.hidden = true; list.hidden = false; }));
        acts.appendChild(button('sheet-btn sheet-btn-primary', 'Set', function () {
          var v = n === 1 ? (unit === 'weeks' ? 'weekly' : 'daily') : unit + ':' + n;
          close();
          opts.onPick(v);
        }));
        panel.appendChild(acts);
        box.appendChild(panel);
        function paint() {
          num.textContent = n + (unit === 'weeks' ? (n === 1 ? ' week' : ' weeks') : (n === 1 ? ' day' : ' days'));
          dBtn.classList.toggle('is-selected', unit === 'days'); wBtn.classList.toggle('is-selected', unit === 'weeks');
          dBtn.setAttribute('aria-pressed', unit === 'days' ? 'true' : 'false'); wBtn.setAttribute('aria-pressed', unit === 'weeks' ? 'true' : 'false');
        }
        paint();
        var actions = el('div', 'sheet-actions');
        actions.appendChild(el('span', 'sheet-spacer'));
        actions.appendChild(button('sheet-btn', 'Close', close));
        box.appendChild(actions);
      });
    }

    // A small centred message with one OK button.
    function openAlert(opts) {
      show(opts, function (box) {
        var actions = el('div', 'sheet-actions');
        actions.appendChild(el('span', 'sheet-spacer'));
        actions.appendChild(button('sheet-btn sheet-btn-primary', opts.button || 'OK', close));
        box.appendChild(actions);
      });
    }

    return {
      open: function (opts) { if (opts.kind === 'date') openDate(opts); else if (opts.kind === 'repeat') openRepeat(opts); else if (opts.kind === 'alert') openAlert(opts); else openTime(opts); },
      close: close,
      isOpen: function () { return isOpen; }
    };
  })();

  // ---------- Date and reminder "pills" ----------
  // A pill is a rounded button showing a value. The real date/time input sits invisibly on top,
  // so tapping the pill opens the phone's own picker. An optional x button clears the value.
  function makePill(o) {
    var wrap = el('span', 'pill-wrap');
    var locked = !!o.locked && !o.set; // locked: it needs something else first (a reminder needs a date)
    var pill = el('span', 'pill kind-' + o.inputType + (o.set ? ' is-set' : '') + (o.overdue ? ' is-overdue' : '') + (locked ? ' is-locked' : ''));
    pill.setAttribute('role', 'button');
    if (locked) pill.setAttribute('aria-disabled', 'true');
    pill.tabIndex = 0;
    pill.setAttribute('aria-label', o.label);
    var text = el('span', 'pill-text');
    text.textContent = o.text;
    // Holds the value (a date "2026-10-25" or a time "18:30"). Never shown: the app's own sheet is the picker.
    var input = el('input');
    input.type = o.inputType;
    input.value = o.inputValue || '';
    input.hidden = true;
    input.tabIndex = -1;
    input.setAttribute('aria-hidden', 'true');
    input.addEventListener('change', function () { o.onChange(input.value); });
    function openPicker() {
      if (locked) { toast(o.locked); return; }
      picker.open({
        kind: o.inputType,
        title: o.sheetTitle,
        sub: o.sub ? o.sub() : '',
        value: input.value,
        min: o.min ? o.min() : '',
        onPick: function (v) { input.value = v; o.onChange(v); },
        onClear: o.set && o.onClear ? o.onClear : null
      });
    }
    pill.addEventListener('click', openPicker);
    pill.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPicker(); }
    });
    pill.appendChild(text);
    pill.appendChild(input);
    wrap.appendChild(pill);

    if (o.set && o.onClear) {
      var x = el('button', 'pill-x');
      x.type = 'button';
      x.textContent = '\u00d7';
      x.title = o.clearLabel;
      x.setAttribute('aria-label', o.clearLabel);
      x.addEventListener('click', o.onClear);
      wrap.appendChild(x);
    }
    return { wrap: wrap, pill: pill };
  }

  // A plain pill-shaped button (used for "Add description").
  function makeButtonPill(text, onClick) {
    var b = el('button', 'pill pill-button kind-note');
    b.type = 'button';
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  }

  // Turns what the reminder picker gave us (a time like "18:30") into a full 'YYYY-MM-DDTHH:MM'.
  // With a task date the reminder is on that date. Without one it is the next time the clock shows that time:
  // today if it is still ahead, otherwise tomorrow. Returns '' (cleared), a string (valid) or null (not usable).
  function parseReminderInput(date, value) {
    if (!value) return '';
    if (/^\d{2}:\d{2}:\d{2}$/.test(value)) value = value.slice(0, 5);
    if (isTimeString(value)) {
      if (date) return date + 'T' + value;
      var today = todayString() + 'T' + value;
      if (reminderMs(today) > Date.now()) return today;
      var t = new Date();
      t.setDate(t.getDate() + 1);
      return localDateString(t) + 'T' + value;
    }
    return normalizeReminder(value) || null; // a full date and time is still accepted
  }

  // Moves a reminder onto a new date, keeping its time. Returns '' when the result is already in the past.
  function shiftReminder(reminder, newDate) {
    var shifted = newDate + 'T' + timePart(reminder);
    return reminderMs(shifted) > Date.now() ? shifted : '';
  }

  function reminderSub(date) {
    return date ? 'On ' + formatDayShort(date) : 'The next time the clock shows it (today, or tomorrow if it has passed)';
  }
  var PAST_MESSAGE = 'That time has already passed. Pick a time that is still ahead.';
  var PAST_DATE_MESSAGE = 'You can only pick today or a later date.';
  var NEEDS_DATE_MESSAGE = 'Pick a date first. A reminder needs a date.';
  var REMINDER_REMOVED_NO_DATE = 'The reminder was removed because a reminder needs a date.';
  var REPEAT_NEEDS_DATE_MESSAGE = 'Pick a date first. A repeating task needs a date.';
  var REPEAT_REMOVED_NO_DATE = 'The repeat was removed because a repeating task needs a date.';
  function isPastDate(date) { return !!date && date < todayString(); }
  function minDate() { return todayString(); }
  // Reminder inputs: with a task date, only a time (and for today only a time still ahead);
  // without one, a date and time that are still ahead.
  function minTimeFor(date) { return date === todayString() ? localTimeString(nextMinuteDate()) : ''; }

  // ---------- The "new task" form ----------
  var newColorPicker = makeColorPicker(null, function (color) { draft.color = color; });
  newColorSlot.appendChild(newColorPicker);

  // Voice typing beside the task box, and under the description box (shown only while that box is open).
  var taskMic = makeMicButton(taskInput, 'the task name', true);
  if (taskMic) taskInput.insertAdjacentElement('afterend', taskMic);
  var descMic = makeMicButton(descInput, 'the description', false);
  var descMicRow = null;
  if (descMic) {
    descMicRow = el('div', 'mic-row');
    descMicRow.hidden = true;
    descMicRow.appendChild(descMic);
    descInput.insertAdjacentElement('afterend', descMicRow);
  }

  var descButton = makeButtonPill('Add description', function () {
    descInput.hidden = !descInput.hidden;
    if (!descInput.hidden) descInput.focus();
    updateDescButton();
  });
  descButton.setAttribute('aria-controls', 'new-desc');
  descInput.addEventListener('input', updateDescButton);

  function updateDescButton() {
    var has = descInput.value.trim() !== '';
    descButton.textContent = descInput.hidden ? (has ? 'Edit description' : 'Add description') : 'Hide description';
    descButton.classList.toggle('is-set', has);
    descButton.setAttribute('aria-expanded', descInput.hidden ? 'false' : 'true');
    if (descMicRow) descMicRow.hidden = descInput.hidden;
  }

  function renderDraftControls() {
    draftSlot.textContent = '';

    var datePill = makePill({
      text: draft.date ? formatDayShort(draft.date) : 'Add date',
      set: !!draft.date,
      inputType: 'date',
      inputValue: draft.date,
      label: 'Task date (optional)',
      sheetTitle: 'Pick a date',
      clearLabel: 'Remove date',
      min: minDate,
      onChange: function (v) { setDraftDate(isDateString(v) ? v : ''); },
      onClear: function () { setDraftDate(''); }
    });

    var reminderPill = makePill({
      text: draft.reminder ? reminderLabel(draft) : 'Add reminder',
      set: !!draft.reminder,
      inputType: 'time',
      inputValue: draft.reminder ? timePart(draft.reminder) : '',
      label: 'Reminder time (optional)',
      locked: draft.date ? '' : NEEDS_DATE_MESSAGE,
      sheetTitle: 'Reminder time',
      sub: function () { return reminderSub(draft.date); },
      clearLabel: 'Remove reminder',
      min: function () { return minTimeFor(draft.date); },
      onChange: function (v) {
        if (v && !draft.date) { toast(NEEDS_DATE_MESSAGE); renderDraftControls(); return; }
        var r = parseReminderInput(draft.date, v);
        if (r === null) { renderDraftControls(); return; }
        if (r && reminderMs(r) <= Date.now()) { toast(PAST_MESSAGE); renderDraftControls(); return; }
        draft.reminder = r;
        renderDraftControls();
      },
      onClear: function () { draft.reminder = ''; renderDraftControls(); }
    });

    var repeatPill = makePill({
      text: draft.repeat ? repeatLabel(draft.repeat) : 'Repeat',
      set: !!draft.repeat,
      inputType: 'repeat',
      inputValue: draft.repeat,
      label: 'Repeat (optional)',
      locked: draft.date ? '' : REPEAT_NEEDS_DATE_MESSAGE,
      sheetTitle: 'Repeat',
      sub: function () { return 'When you tick it, the next one appears by itself.'; },
      clearLabel: 'Remove repeat',
      onChange: function (v) {
        if (v && !draft.date) { toast(REPEAT_NEEDS_DATE_MESSAGE); renderDraftControls(); return; }
        draft.repeat = normalizeRepeat(v);
        renderDraftControls();
      },
      onClear: function () { draft.repeat = ''; renderDraftControls(); }
    });

    draftSlot.appendChild(datePill.wrap);
    draftSlot.appendChild(reminderPill.wrap);
    draftSlot.appendChild(repeatPill.wrap);
    draftSlot.appendChild(descButton);
    updateDescButton();
  }

  function setDraftDate(date) {
    if (isPastDate(date)) { toast(PAST_DATE_MESSAGE); renderDraftControls(); return; }
    draft.date = date;
    if (!date && draft.reminder) {
      draft.reminder = '';
      toast(REMINDER_REMOVED_NO_DATE);
    }
    if (!date && draft.repeat) {
      draft.repeat = '';
      toast(REPEAT_REMOVED_NO_DATE);
    }
    if (date && draft.reminder) {
      var shifted = shiftReminder(draft.reminder, date);
      if (!shifted) toast('The reminder was removed because that time has already passed on the chosen date.');
      draft.reminder = shifted;
    }
    renderDraftControls();
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var text = taskInput.value.trim();
    if (!text) {
      // Say clearly what is missing. The date, reminder, repeat and description already chosen are kept.
      picker.open({
        kind: 'alert', title: 'Give your task a name',
        sub: 'Type what you need to do, then tap Add. The date, reminder, repeat and description you chose are kept.',
        onClose: function () {
          taskInput.focus();
          taskInput.classList.remove('is-missing');
          void taskInput.offsetWidth;
          taskInput.classList.add('is-missing');
          setTimeout(function () { taskInput.classList.remove('is-missing'); }, 900);
        }
      });
      return;
    }

    if (isPastDate(draft.date)) { // the day changed while the form was open
      toast(PAST_DATE_MESSAGE);
      draft.date = '';
      draft.reminder = '';
      draft.repeat = '';
      renderDraftControls();
      return;
    }
    var reminder = draft.reminder;
    if (reminder && reminderMs(reminder) <= Date.now()) {
      reminder = '';
      toast(PAST_MESSAGE);
    }

    var undated = draft.date === '';
    var newId = makeId();
    var repeat = undated ? '' : normalizeRepeat(draft.repeat);
    var task = {
      id: newId,
      nid: nextNid(),
      text: text,
      description: descInput.value.trim().slice(0, DESC_MAX),
      done: false,
      date: draft.date,          // stays empty unless you picked a date
      slot: undated ? '^' : '',  // a new undated task goes to the very top
      color: draft.color,
      reminder: reminder,
      repeat: repeat,
      series: repeat ? newId : '',
      notified: false,
      order: undated ? topOrderFloating(0, null) : topOrder(draft.date, null)
    };

    tasks.unshift(task);
    placeByPriority(task, 'place');
    justAddedId = task.id;
    saveTasks();

    taskInput.value = '';
    descInput.value = '';
    descInput.hidden = true;
    draft = { date: '', reminder: '', color: null, repeat: '' };
    newColorPicker.reset();
    renderDraftControls();
    renderAll();
    taskInput.focus();
    checkReminders();
  });

  // ---------- Changing a task ----------
  function changeTaskDate(task, value) {
    var date = isDateString(value) ? value : '';
    if (date === task.date) { renderAll(); return; }
    if (isPastDate(date)) { toast(PAST_DATE_MESSAGE); renderAll(); return; }

    task.date = date;
    task.notified = false; // a new date is a new deadline
    if (date) {
      task.slot = '';
      if (task.reminder) {
        var shifted = shiftReminder(task.reminder, date);
        if (!shifted) toast('The reminder for "' + firstLine(task.text, 40) + '" was removed because that time has already passed on the new date.');
        task.reminder = shifted;
        task.notified = false;
      }
      placeByPriority(task, 'place'); // by the default order inside its new day; other tasks keep their order
    } else {
      if (task.reminder) {
        task.reminder = ''; // a reminder needs a date
        toast(REMINDER_REMOVED_NO_DATE);
      }
      if (task.repeat) {
        task.repeat = ''; // so does a repeat
        toast(REPEAT_REMOVED_NO_DATE);
      }
      task.slot = '^';                    // an undated task goes to the very top list
      placeByPriority(task, 'place');
    }
    saveTasks();
    renderAll();
  }

  function changeTaskReminder(task, value) {
    if (value && !task.date && !task.reminder) { toast(NEEDS_DATE_MESSAGE); renderAll(); return; }
    var r = parseReminderInput(task.date, value);
    if (r === null) { renderAll(); return; }
    if (r && reminderMs(r) <= Date.now()) {
      toast(PAST_MESSAGE);
      renderAll(); // puts the old value back
      return;
    }
    var wasAuto = !isManualList(task);
    task.reminder = r;
    task.notified = false; // a changed reminder is a new reminder; the old time no longer applies
    placeByPriority(task, 'adjust', wasAuto);
    saveTasks();
    renderAll();
    checkReminders();
  }

  // ---------- Ticking, repeating, carrying over, snoozing ----------
  // Creates the next copy of a repeating task: its next date (today or later), the same reminder time, colour and text.
  // Returns the new task, or null when there is nothing to create (not repeating, or that copy already exists).
  function spawnNext(task) {
    if (!task.repeat || !task.date) return null;
    var today = todayString();
    var next = nextRepeatDate(task.date, task.repeat);
    var guard = 0;
    while (next && next < today && guard++ < 2000) next = nextRepeatDate(next, task.repeat);
    if (!next) return null;
    if (!task.series) task.series = task.id;
    for (var i = 0; i < tasks.length; i++) {
      if (tasks[i] !== task && tasks[i].series === task.series && tasks[i].date === next) return null;
    }
    var reminder = task.reminder ? next + 'T' + timePart(task.reminder) : '';
    var id = makeId();
    var copy = {
      id: id,
      nid: nextNid(),
      text: task.text,
      description: task.description,
      done: false,
      date: next,
      slot: '',
      color: task.color,
      reminder: reminder,
      repeat: task.repeat,
      series: task.series,
      // a reminder time that has already passed today is not announced as if it were new
      notified: !!reminder && reminderMs(reminder) <= Date.now(),
      order: topOrder(next, null)
    };
    tasks.unshift(copy);
    placeByPriority(copy, 'place');
    return copy;
  }

  // Ticks or unticks a task. Ticking a repeating task creates its next copy. Returns { spawned }.
  function setDone(task, done) {
    var spawned = null;
    if (task.done !== done) {
      task.done = done;
      if (done && task.repeat) spawned = spawnNext(task);
      saveTasks();
    }
    return { spawned: spawned };
  }

  function undoDone(task, spawned) {
    if (!findTask(task.id)) return;
    task.done = false;
    if (spawned && !spawned.done) tasks = tasks.filter(function (t) { return t !== spawned; });
    saveTasks();
    renderAll();
  }

  function doneMessage(spawned) {
    return spawned ? 'Done. Next one: ' + formatDayShort(spawned.date) : 'Marked as done.';
  }

  // Earlier days' unfinished tasks. "Move to today" gives them today's date (a reminder time that has already passed is dropped).
  function carryList() {
    var today = todayString();
    return tasks.filter(function (t) { return !t.done && t.date && t.date < today; });
  }
  function snapshotAll() {
    return tasks.map(function (t) {
      return { t: t, date: t.date, slot: t.slot, reminder: t.reminder, notified: t.notified, order: t.order };
    });
  }
  function restoreAll(snap) {
    snap.forEach(function (x) {
      if (tasks.indexOf(x.t) === -1) return;
      x.t.date = x.date; x.t.slot = x.slot; x.t.reminder = x.reminder; x.t.notified = x.notified; x.t.order = x.order;
    });
    saveTasks();
    renderAll();
  }
  function carryOver(list) {
    list = list.filter(function (t) { return tasks.indexOf(t) !== -1 && !t.done && t.date && t.date < todayString(); });
    if (!list.length) { toast('Nothing to move: no unfinished tasks from earlier days.', 'info'); return; }
    var snap = snapshotAll();
    var today = todayString();
    var dropped = 0;
    list.forEach(function (t) {
      t.date = today;
      t.slot = '';
      if (t.reminder) {
        var shifted = shiftReminder(t.reminder, today);
        if (!shifted) dropped++;
        t.reminder = shifted;
      }
      t.notified = false;
    });
    list.forEach(function (t) { placeByPriority(t, 'place'); });
    saveTasks();
    renderAll();
    dropBannerKey('carry');
    var msg = 'Moved ' + plural(list.length, 'task') + ' to today.' + (dropped ? ' ' + plural(dropped, 'reminder') + ' removed because the time had passed.' : '');
    offerUndo(msg, function () { restoreAll(snap); });
  }
  function dropBannerKey(key) {
    bannerList().forEach(function (b) { if (b.dataset.key === key) dropBanner(b); });
  }
  // Shown when the app opens and when a new day starts (not on every change, so closing it keeps it closed).
  function updateCarryBanner() {
    var list = carryList();
    dropBannerKey('carry');
    if (!list.length) return;
    addBanner({
      tone: 'warn', icon: 'alert', key: 'carry', id: 'carry-banner',
      title: plural(list.length, 'unfinished task') + ' from earlier days',
      text: 'Move ' + (list.length === 1 ? 'it' : 'them') + ' to today in one tap.',
      actions: [bannerButton('Move to today', true, function () { carryOver(carryList()); })]
    });
  }

  // Snooze: a new reminder 10 minutes or 1 hour from now, or tomorrow at 9:00 AM.
  function snoozeReminder(kind) {
    var d;
    if (kind === 'tomorrow') { d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); }
    else d = new Date(Math.ceil((Date.now() + (kind === 'h1' ? 60 : 10) * 60000) / 60000) * 60000);
    return localDateString(d) + 'T' + localTimeString(d);
  }
  function snoozeTask(task, kind) {
    if (!task || task.done || !findTask(task.id)) return '';
    var r = snoozeReminder(kind);
    var wasAuto = !isManualList(task);
    task.reminder = r;
    task.notified = false; // a new reminder
    placeByPriority(task, 'adjust', wasAuto);
    saveTasks();
    renderAll();
    checkReminders();
    return r;
  }
  function snoozedText(r) {
    return 'Snoozed to ' + (datePart(r) === todayString() ? '' : formatDayShort(datePart(r)) + ', ') + formatTime12(timePart(r)) + '.';
  }
  // The three Snooze buttons shown on an in-app "Overdue" message.
  function snoozeButtons(task, ref) {
    var nodes = [];
    var label = el('span', 'banner-label');
    label.textContent = 'Snooze';
    nodes.push(label);
    [['m10', '10 min'], ['h1', '1 hour'], ['tomorrow', 'Tomorrow']].forEach(function (p) {
      nodes.push(bannerButton(p[1], false, function () {
        var r = snoozeTask(task, p[0]);
        dropBanner(ref.box);
        if (r) toast(snoozedText(r), 'info');
      }));
    });
    return nodes;
  }

  // ---------- Drawing one task row ----------
  // "5 min late", "3 h late", "2 days late"
  function lateText(ms) {
    var min = Math.max(1, Math.floor(ms / 60000));
    if (min < 60) return min + ' min late';
    var hrs = Math.floor(min / 60);
    if (hrs < 24) return hrs + ' h late';
    var days = Math.floor(hrs / 24);
    return days + (days === 1 ? ' day late' : ' days late');
  }

  function isOverdue(task) {
    var due = deadlineMs(task);
    return !task.done && !isNaN(due) && due <= Date.now();
  }

  function renderTask(task) {
    var li = el('li', 'task');
    li.dataset.id = task.id;
    if (task.id === justAddedId) { li.classList.add('enter'); justAddedId = ''; }

    var handle = el('span', 'drag-handle');
    handle.title = 'Drag to reorder';

    var check = el('input');
    check.type = 'checkbox';
    check.checked = task.done;
    check.setAttribute('aria-label', 'Mark task as done');

    var main = el('div', 'task-main');
    var text = el('span', 'task-text');
    text.textContent = task.text;
    text.tabIndex = 0;
    text.setAttribute('role', 'button');
    text.title = 'Tap to edit';
    main.appendChild(text);

    var descEl = null;
    if (task.description) {
      descEl = el('div', 'task-desc');
      descEl.textContent = task.description;
      descEl.tabIndex = 0;
      descEl.setAttribute('role', 'button');
      descEl.title = 'Tap to edit the description';
      main.appendChild(descEl);
    }

    var del = el('button', 'delete-btn');
    del.type = 'button';
    del.textContent = '×';
    del.title = 'Delete task';
    del.setAttribute('aria-label', 'Delete task');

    var meta = el('div', 'meta');
    var picker = makeColorPicker(task.color, function (color) {
      var wasAuto = !isManualList(task);
      task.color = color;
      var moved = placeByPriority(task, 'adjust', wasAuto);
      saveTasks();
      if (moved) renderAll(); else paintRow();
    });

    var datePill = makePill({
      text: task.date ? 'Change date' : 'Add date',
      set: !!task.date,
      inputType: 'date',
      inputValue: task.date,
      label: 'Task date (optional)',
      sheetTitle: 'Pick a date',
      clearLabel: 'Remove date',
      min: minDate,
      onChange: function (v) { changeTaskDate(task, v); },
      onClear: function () { changeTaskDate(task, ''); }
    });

    var reminderPill = makePill({
      text: task.reminder ? reminderLabel(task) : 'Add reminder',
      set: !!task.reminder,
      overdue: isOverdue(task),
      sheetTitle: 'Reminder time',
      sub: function () { return reminderSub(task.date); },
      min: function () { return minTimeFor(task.date); },
      inputType: 'time',
      inputValue: task.reminder ? timePart(task.reminder) : '',
      label: 'Reminder time (optional)',
      locked: task.date ? '' : NEEDS_DATE_MESSAGE,
      clearLabel: 'Remove reminder',
      onChange: function (v) { changeTaskReminder(task, v); },
      onClear: function () {
        task.reminder = '';
        task.notified = false;
        saveTasks();
        renderAll();
      }
    });
    var repeatPill = makePill({
      text: task.repeat ? repeatLabel(task.repeat) : 'Repeat',
      set: !!task.repeat,
      inputType: 'repeat',
      inputValue: task.repeat,
      label: 'Repeat (optional)',
      locked: task.date ? '' : REPEAT_NEEDS_DATE_MESSAGE,
      sheetTitle: 'Repeat',
      sub: function () { return 'When you tick it, the next one appears by itself.'; },
      clearLabel: 'Remove repeat',
      onChange: function (v) {
        if (v && !task.date) { toast(REPEAT_NEEDS_DATE_MESSAGE); renderAll(); return; }
        task.repeat = normalizeRepeat(v);
        task.series = task.repeat ? (task.series || task.id) : task.series;
        saveTasks();
        renderAll();
      },
      onClear: function () { task.repeat = ''; saveTasks(); renderAll(); }
    });
    var overdueBadge = el('span', 'overdue-badge');
    overdueBadge.textContent = 'Overdue';
    overdueBadge.hidden = true;
    main.insertBefore(overdueBadge, text);

    meta.appendChild(picker);
    meta.appendChild(datePill.wrap);
    meta.appendChild(reminderPill.wrap);
    meta.appendChild(repeatPill.wrap);
    if (!task.done && task.date && task.date < renderedToday) {
      meta.appendChild(makeButtonPill('Move to today', function () { carryOver([task]); }));
    }
    if (!task.description) {
      meta.appendChild(makeButtonPill('Add description', function () { startDescEdit(); }));
    }

    li.appendChild(handle);
    li.appendChild(check);
    li.appendChild(main);
    li.appendChild(del);
    li.appendChild(meta);

    // Makes the row look like the task's data.
    function paintRow() {
      li.classList.toggle('done', task.done);
      COLORS.forEach(function (c) { li.classList.toggle('p-' + c, task.color === c); });
      var overdue = isOverdue(task);
      li.classList.toggle('overdue', overdue);
      reminderPill.pill.classList.toggle('is-overdue', overdue);
      datePill.pill.classList.toggle('is-overdue', overdue);
      overdueBadge.hidden = !overdue;
      if (overdue) overdueBadge.textContent = 'Overdue \u00b7 ' + lateText(Date.now() - deadlineMs(task));
    }
    li.paintRow = paintRow;

    check.addEventListener('change', function () {
      var res = setDone(task, check.checked);
      if (res.spawned || filterActive()) renderAll(); else paintRow();
      if (check.checked) offerUndo(doneMessage(res.spawned), function () { undoDone(task, res.spawned); });
    });

    var removing = false;
    del.addEventListener('click', function () {
      if (removing) return;
      removing = true;
      var oldIndex = tasks.indexOf(task);
      tasks = tasks.filter(function (t) { return t.id !== task.id; });
      saveTasks();
      offerUndo('Task deleted.', function () {
        if (findTask(task.id)) return;
        tasks.splice(Math.min(oldIndex, tasks.length), 0, task);
        saveTasks();
        renderAll();
      });
      if (!motionAllowed()) { renderAll(); return; }
      // Slide the row out, then redraw. The task is already gone from the saved data.
      li.style.maxHeight = li.offsetHeight + 'px';
      void li.offsetHeight;
      li.classList.add('leaving');
      setTimeout(renderAll, 300);
    });

    // Tap the task name to edit it. Enter or tapping away saves; Escape cancels.
    function startEdit() {
      var input = el('input', 'task-edit');
      input.type = 'text';
      input.value = task.text;
      input.maxLength = 200;
      input.setAttribute('aria-label', 'Edit task');
      main.replaceChild(input, text);
      input.focus();
      input.select();

      var finished = false;
      function finish(save) {
        if (finished) return;
        finished = true;
        var v = input.value.trim();
        if (save && v && v !== task.text) {
          task.text = v;
          saveTasks();
        }
        text.textContent = task.text;
        main.replaceChild(text, input);
      }
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        else if (e.key === 'Escape') { finish(false); }
      });
      input.addEventListener('blur', function () { finish(true); });
    }
    text.addEventListener('click', startEdit);
    text.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); startEdit(); }
    });

    // Add or edit the description. Save and Cancel are explicit buttons so nothing is lost by accident.
    function startDescEdit() {
      if (main.querySelector('.desc-editor')) return;
      var box = el('div', 'desc-editor');
      var area = el('textarea');
      area.rows = 3;
      area.maxLength = DESC_MAX;
      area.value = task.description;
      area.placeholder = 'Description (optional)';
      area.setAttribute('aria-label', 'Task description');
      var actions = el('div', 'desc-actions');
      var save = el('button', 'desc-save');
      save.type = 'button';
      save.textContent = 'Save';
      var cancel = el('button', 'desc-cancel');
      cancel.type = 'button';
      cancel.textContent = 'Cancel';
      var mic = makeMicButton(area, 'the description', false);
      if (mic) { mic.classList.add('in-actions'); actions.appendChild(mic); }
      actions.appendChild(save);
      actions.appendChild(cancel);
      box.appendChild(area);
      box.appendChild(actions);
      if (descEl) descEl.hidden = true;
      main.appendChild(box);
      area.focus();

      function close() {
        box.remove();
        if (descEl) descEl.hidden = false;
      }
      save.addEventListener('click', function () {
        task.description = area.value.trim().slice(0, DESC_MAX);
        saveTasks();
        renderAll();
      });
      cancel.addEventListener('click', close);
      area.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { e.preventDefault(); close(); }
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save.click(); }
      });
    }
    if (descEl) {
      descEl.addEventListener('click', startDescEdit);
      descEl.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); startDescEdit(); }
      });
    }

    paintRow();
    return li;
  }

  // ---------- Drawing the whole list ----------
  function updateEmpty() {
    emptyEl.hidden = tasks.length > 0;
  }

  // ---------- Search and filter ----------
  // Only hides tasks on screen; nothing is changed. While a search or filter is on, dragging is switched off
  // (a drag in a partly hidden list could not know where the hidden tasks belong).
  var filterMode = 'all';
  var searchText = '';
  var FILTERS = [['all', 'All'], ['todo', 'To do'], ['done', 'Done'], ['overdue', 'Overdue'], ['red', 'Red'], ['yellow', 'Yellow'], ['green', 'Green']];
  function filterActive() { return filterMode !== 'all' || searchText !== ''; }
  function taskVisible(t) {
    if (searchText && (t.text + ' ' + t.description).toLowerCase().indexOf(searchText) === -1) return false;
    switch (filterMode) {
      case 'todo': return !t.done;
      case 'done': return t.done;
      case 'overdue': return isOverdue(t);
      case 'red': case 'yellow': case 'green': return t.color === filterMode;
      default: return true;
    }
  }
  function paintFilterChips() {
    Array.prototype.forEach.call(filterChips.children, function (b) {
      var on = b.dataset.filter === filterMode;
      b.classList.toggle('is-selected', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (searchClear) searchClear.hidden = searchInput.value === '';
  }
  if (filterChips && searchInput) {
    FILTERS.forEach(function (f) {
      var b = el('button', 'chip chip-' + f[0]);
      b.type = 'button';
      b.dataset.filter = f[0];
      if (f[0] === 'red' || f[0] === 'yellow' || f[0] === 'green') {
        var d = el('span', 'chip-dot dot-' + f[0]);
        d.setAttribute('aria-hidden', 'true');
        b.appendChild(d);
      }
      b.appendChild(document.createTextNode(f[1]));
      b.addEventListener('click', function () { filterMode = f[0]; paintFilterChips(); renderAll(); });
      filterChips.appendChild(b);
    });
    searchInput.addEventListener('input', function () {
      searchText = searchInput.value.trim().toLowerCase();
      paintFilterChips();
      renderAll();
    });
    searchClear.addEventListener('click', function () {
      searchInput.value = '';
      searchText = '';
      paintFilterChips();
      renderAll();
      searchInput.focus();
    });
    paintFilterChips();
  }

  function byOrder(a, b) {
    return (a.order - b.order) || (tasks.indexOf(a) - tasks.indexOf(b));
  }

  function renderAll() {
    if (dragging) return; // never rebuild the list in the middle of a drag

    sortables.forEach(function (s) { try { s.destroy(); } catch (e) { /* ignore */ } });
    sortables = [];
    renderedToday = todayString();
    updateHero();
    listEl.textContent = '';

    var keys = datedKeys();
    var datedBy = {};
    var segments = [];
    for (var s = 0; s <= keys.length; s++) segments.push([]);
    var anyUndated = false;
    var filtering = filterActive();
    var shown = 0;
    document.body.classList.toggle('no-sort', !canSort || filtering); // reordering is off while a filter hides tasks

    tasks.forEach(function (task) {
      if (filtering && !taskVisible(task)) return;
      shown++;
      if (task.date) {
        (datedBy[task.date] = datedBy[task.date] || []).push(task);
      } else {
        anyUndated = true;
        segments[segmentIndex(task, keys)].push(task);
      }
    });

    for (var k = 0; k <= keys.length; k++) {
      // Undated tasks: one list per gap, so they can be dropped above, between or below the date groups.
      if (anyUndated && !(filtering && !segments[k].length)) listEl.appendChild(renderFloatingSegment(k, segments[k].sort(byOrder), slotForSegment(k, keys)));
      if (k < keys.length && datedBy[keys[k]]) listEl.appendChild(renderDateGroup(keys[k], datedBy[keys[k]].sort(byOrder)));
    }

    updateEmpty();
    if (filterBar) filterBar.hidden = tasks.length === 0;
    if (noMatchEl) noMatchEl.hidden = !(filtering && tasks.length && !shown);
  }

  function renderDateGroup(date, group) {
    var section = el('section', 'day' + (date === renderedToday ? ' is-today' : ''));
    section.dataset.date = date;

    var heading = el('h2', 'day-title');
    var label = dayLabel(date);
    heading.textContent = label.main;
    if (label.sub) {
      var sub = el('span', 'day-date');
      sub.textContent = label.sub;
      heading.appendChild(sub);
    }

    var list = el('ul', 'task-list');
    group.forEach(function (task) { list.appendChild(renderTask(task)); });
    section.appendChild(heading);
    section.appendChild(list);
    makeSortable(list, 'date-' + date);
    return section;
  }

  function renderFloatingSegment(index, group, slot) {
    var section = el('section', 'floating' + (group.length ? '' : ' is-empty'));
    section.dataset.segment = String(index);
    section.dataset.slot = slot;

    var heading = el('h2', 'day-title seg-title');
    heading.textContent = 'Anytime';
    var none = el('span', 'day-date');
    none.textContent = 'No date';
    heading.appendChild(none);

    var list = el('ul', 'task-list floating-list');
    list.dataset.slot = slot;
    group.forEach(function (task) { list.appendChild(renderTask(task)); });
    section.appendChild(heading);
    section.appendChild(list);
    makeSortable(list, 'floating');
    return section;
  }

  // Dated groups only reorder inside themselves. All the "Anytime" lists share one group name,
  // so an undated task can be dragged from any of them into any other.
  function makeSortable(list, groupName) {
    if (!canSort || filterActive()) return;
    sortables.push(Sortable.create(list, {
      group: groupName,
      draggable: '.task',
      handle: '.drag-handle',   // only the grip starts a drag, so taps elsewhere never move a task
      forceFallback: true,       // same behaviour for mouse and touch
      fallbackOnBody: true,
      fallbackTolerance: 3,
      emptyInsertThreshold: 32,  // lets you drop into an empty gap
      scrollSensitivity: 80,
      animation: 0,
      ghostClass: 'sortable-ghost',
      chosenClass: 'sortable-chosen',
      onStart: function () { dragging = true; document.body.classList.add('is-dragging'); },
      onEnd: onDragEnd
    }));
  }

  // Saves exactly what is on screen: the order of each list that was touched, and for undated
  // tasks the gap they now sit in.
  function onDragEnd(evt) {
    dragging = false;
    document.body.classList.remove('is-dragging');

    var lists = [evt.from];
    if (evt.to && evt.to !== evt.from) lists.push(evt.to);
    lists.forEach(function (list) {
      var slot = list.dataset.slot; // only the "Anytime" lists have one
      Array.prototype.filter.call(list.children, function (c) { return c.classList.contains('task'); })
        .forEach(function (li, i) {
          var task = findTask(li.dataset.id);
          if (!task) return;
          task.order = i;
          task.manual = true; // you arranged this list: from now on nothing in it is moved automatically
          if (slot !== undefined && task.date === '') task.slot = slot;
        });
    });
    saveTasks();

    // Moved to a different gap: redraw so headings and empty gaps are right.
    // Done after Sortable has finished with this drag.
    if (evt.to && evt.to !== evt.from) setTimeout(renderAll, 0);
  }

  // ---------- Overdue alerts ----------
  // A task's deadline is its reminder time, or (with only a date) 12:00 am on the day after that date.
  // When the deadline passes and the task is not ticked, it is marked "Overdue" and one alert is sent.
  // The alert is "pending" while `notified` is false. Only this one function decides when the open app
  // shows it, and it runs from one timer, so an alert can never show twice from a re-draw, refresh or edit.
  //
  //  - Deadline passes while the app is open: in-app banner (+ a system notification on the web;
  //    in the Android app the phone's own alarm shows the notification).
  //  - Task is ticked before the deadline: the alert is skipped silently and never fires later,
  //    even if you untick the task (it is still marked Overdue, because it is).
  //  - The deadline passed while the app was closed: on the next open you get one "Overdue" banner
  //    (several at once are combined into one); no new system notification for something that old.
  function checkReminders() {
    if (!booted) return;

    // A new day started while the app was open: refresh the "Today" heading and the earliest allowed date.
    if (todayString() !== renderedToday) { renderAll(); renderDraftControls(); updateCarryBanner(); }

    var now = Date.now();
    var changed = false;
    var missed = [];
    var fresh = [];

    tasks.forEach(function (task) {
      if (task.notified) return;
      if (!task.reminder && !task.date) return;
      var due = deadlineMs(task);
      if (isNaN(due)) { task.reminder = ''; changed = true; return; }
      if (due > now) return;

      if (task.done) {
        task.notified = true;
        changed = true;
        return;
      }
      if (!claimReminder(task)) {
        task.notified = true; // another open tab already showed it
        return;
      }
      task.notified = true;
      saveTasks(); // mark as shown before showing, so nothing can show it twice
      if (now - due <= ON_TIME_WINDOW_MS) fresh.push(task);
      else missed.push(task);
    });

    // Three or more at once (for example at midnight) become one combined message instead of a pile.
    var grouped = fresh.length >= 3;
    fresh.forEach(function (task) { fireOverdue(task, grouped); });
    if (grouped) missed = missed.concat(fresh);

    if (changed) saveTasks();
    showMissedOverdue(missed);

    Array.prototype.forEach.call(listEl.querySelectorAll('.task'), function (li) { li.paintRow(); });
  }

  // If two tabs are open, only the first one to claim a reminder shows it.
  function claimReminder(task) {
    try {
      var data = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      for (var i = 0; i < data.length; i++) {
        if (data[i] && data[i].id === task.id) {
          return !(data[i].notified === true && data[i].reminder === task.reminder && data[i].date === task.date);
        }
      }
    } catch (e) { /* if storage can't be read, just show it */ }
    return true;
  }

  function overdueBanner(task) {
    var ref = { box: null };
    ref.box = addBanner({
      tone: 'overdue', key: 'overdue-' + task.id, title: 'Overdue',
      text: firstLine(task.text, 80) + ' \u00b7 was due ' + deadlineLabel(task),
      actions: snoozeButtons(task, ref)
    });
  }

  // The in-app message. (The system notification comes from the phone's own alarm in the Android app.)
  function fireOverdue(task, noBanner) {
    if (!noBanner) overdueBanner(task);
  }

  function showMissedOverdue(missed) {
    if (!missed.length) return;
    if (missed.length === 1) {
      overdueBanner(missed[0]);
      return;
    }
    var names = missed.slice(0, 3).map(function (t) { return '"' + firstLine(t.text, 30) + '"'; }).join(', ');
    addBanner({ tone: 'overdue', key: 'overdue-group', title: missed.length + ' tasks are overdue', text: names + (missed.length > 3 ? ' and ' + (missed.length - 3) + ' more' : '') });
  }

  setInterval(checkReminders, CHECK_EVERY_MS);
  // Phones slow down timers in background tabs, so also check whenever you come back.
  function onResume() {
    handleSettingsReturn();
    pullWidgetToggles().then(function () {
      checkReminders();
      scheduleNativeSync();
    });
    refreshNotifyStatus();
    maybeAutoBackup();
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) onResume(); });
  window.addEventListener('focus', onResume);
  window.addEventListener('pageshow', checkReminders);

  // Another tab changed the tasks: show the latest.
  window.addEventListener('storage', function (e) {
    if (e.key === STORAGE_KEY && booted) {
      tasks = loadTasks();
      autoSortAll();
      renderAll();
    }
  });

  // ---------- Android app: phone alarms for reminders ----------
  // Every pending reminder is registered with the phone's alarm system, so it fires even when the
  // app is completely closed (and again after a reboot). This function makes the phone's list match
  // the tasks exactly: new and changed reminders are scheduled, removed / completed / deleted ones are cancelled.
  var channelPromise = null;
  var syncTimer = null;
  var syncRunning = false;
  var syncAgain = false;

  function ensureChannel() {
    if (!LN) return Promise.resolve(false);
    if (!channelPromise) {
      channelPromise = LN.createChannel({
        id: CHANNEL_ID,
        name: 'Task reminders',
        description: 'Reminders for your tasks',
        importance: 4,
        visibility: 1,
        vibration: true
      }).then(function () { return true; }, function () { return false; });
    }
    return channelPromise;
  }

  function exactAlarmsAllowed() {
    return LN.checkExactNotificationSetting().then(
      function (r) { return !r || r.exact_alarm !== 'denied'; },
      function () { return true; }
    );
  }

  // The Snooze buttons on an overdue notification. Registered once; if the phone refuses, notifications just have no buttons.
  var actionsPromise = null;
  function ensureActionTypes() {
    if (!LN || typeof LN.registerActionTypes !== 'function') return Promise.resolve(false);
    if (!actionsPromise) {
      actionsPromise = LN.registerActionTypes({
        types: [{ id: ACTION_TYPE_ID, actions: [
          { id: 'snooze10', title: 'Snooze 10m' },
          { id: 'snooze60', title: 'Snooze 1h' },
          { id: 'snoozeTomorrow', title: 'Tomorrow' }
        ] }]
      }).then(function () { return true; }, function () { return false; });
    }
    return actionsPromise;
  }

  function nativeBody(task) {
    var body = 'Was due ' + deadlineLabel(task);
    if (task.description) body += ' · ' + firstLine(task.description, 100);
    return body;
  }

  function buildNativeNotification(task, due, key, channelOk, exactOk, actionsOk) {
    var n = {
      id: task.nid,
      title: 'Overdue: ' + task.text,
      body: nativeBody(task),
      schedule: { at: new Date(due), allowWhileIdle: true },
      smallIcon: 'ic_stat_todo',
      iconColor: '#3B6CF6',
      extra: { key: key, taskId: task.id },
      isExactNotification: exactOk
    };
    if (channelOk) n.channelId = CHANNEL_ID;
    if (actionsOk) n.actionTypeId = ACTION_TYPE_ID;
    if (task.description) n.largeBody = task.description;
    return n;
  }

  // The home-screen widget ("Today") only displays: the app hands it the tasks of today and the next few days
  // (the next days so it already has them when midnight passes) and it picks today's by the phone's own date.
  var lastWidgetJson = '';

  function syncWidget() {
    if (!isNativeApp || !AppSettings || typeof AppSettings.setWidgetTasks !== 'function' || !booted) return;
    var from = dayStart(todayString());
    var list = tasks.filter(function (t) {
      return t.date && isDateString(t.date) && dayStart(t.date) >= from && dayStart(t.date) <= from + 4 * 86400000;
    }).sort(function (a, b) { return (a.order - b.order) || (tasks.indexOf(a) - tasks.indexOf(b)); })
      .map(function (t) { return { i: t.id, d: t.date, t: firstLine(t.text, 120), x: t.done ? 1 : 0 }; });
    var json = JSON.stringify(list);
    if (json === lastWidgetJson) return;
    try {
      AppSettings.setWidgetTasks({ tasks: json }).then(function () { lastWidgetJson = json; }, function () { /* no widget support in this build */ });
    } catch (e) { /* ignore */ }
  }

  // Tapping a task on the home-screen widget ticks or unticks it there at once; the app picks the change up here.
  function pullWidgetToggles() {
    if (!isNativeApp || !AppSettings || typeof AppSettings.takeWidgetToggles !== 'function' || !booted) return Promise.resolve();
    return AppSettings.takeWidgetToggles().then(function (r) {
      var list;
      try { list = JSON.parse((r && r.toggles) || '[]'); } catch (e) { list = []; }
      if (!Array.isArray(list) || !list.length) return;
      var changed = false;
      list.forEach(function (x) {
        var t = x && typeof x.i === 'string' ? findTask(x.i) : null;
        if (!t) return;
        var want = x.x === 1;
        if (t.done === want) return;
        setDone(t, want);
        changed = true;
      });
      if (changed) renderAll();
    }, function () { /* an older build without the widget: nothing to pick up */ });
  }

  var widgetAddBtn = document.getElementById('widget-add');
  var widgetMsg = document.getElementById('widget-msg');
  function setWidgetMessage(text, isError) {
    if (!widgetMsg) return;
    widgetMsg.textContent = text;
    widgetMsg.classList.toggle('is-error', !!isError);
    widgetMsg.classList.toggle('is-ok', !!text && !isError);
  }
  var WIDGET_MANUAL = 'Your home screen did not offer to place it. Press and hold an empty spot on the home screen, choose Widgets, then Cheqlist: today.';
  if (isNativeApp && AppSettings && typeof AppSettings.addWidget === 'function' && widgetAddBtn) {
    document.getElementById('widget-box').hidden = false;
    widgetAddBtn.addEventListener('click', function () {
      lastWidgetJson = ''; // make sure the widget has the current tasks before it appears
      syncWidget();
      setWidgetMessage('', false);
      var asked;
      try { asked = AppSettings.addWidget(); } catch (e) { setWidgetMessage(WIDGET_MANUAL, true); return; }
      asked.then(function (r) {
        if (r && r.started) setWidgetMessage('Choose where to place the widget on your home screen. To resize or move it later, press and hold it there.', false);
        else setWidgetMessage(WIDGET_MANUAL, true);
      }, function () { setWidgetMessage(WIDGET_MANUAL, true); });
    });
  }

  function scheduleNativeSync() {
    syncWidget();
    if (!LN || !booted) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(runNativeSync, 150);
  }

  function runNativeSync() {
    if (syncRunning) { syncAgain = true; return; }
    syncRunning = true;
    var failure = null;
    nativeSync().catch(function (e) { failure = e; }).then(function () {
      syncRunning = false;
      if (failure) {
        lastNotifyError = 'could not set the phone alarms (' + errText(failure) + ')';
        refreshNotifyStatus();
      } else if (lastNotifyError.indexOf('phone alarms') !== -1) {
        lastNotifyError = '';
        refreshNotifyStatus();
      }
      if (syncAgain) { syncAgain = false; runNativeSync(); }
    });
  }

  function nativeSync() {
    return LN.checkPermissions().then(function (perm) {
      // Never ask for permission from here: that only happens when you press "Enable notifications".
      if (!perm || perm.display !== 'granted') return null;
      var muted = notifyMuted();
      return Promise.all([ensureChannel(), exactAlarmsAllowed(), LN.getPending(), ensureActionTypes()]).then(function (r) {
        var channelOk = r[0];
        var exactOk = r[1];
        var pending = (r[2] && r[2].notifications) || [];
        var actionsOk = r[3];
        var now = Date.now();

        var desired = {};
        var list = [];
        tasks.forEach(function (t) {
          if (muted || (!t.reminder && !t.date) || t.done || t.notified) return;
          var due = deadlineMs(t);
          if (isNaN(due) || due <= now + 2000) return;
          var key = [t.id, t.reminder, t.date, t.text, t.description, actionsOk ? 'a1' : ''].join('|');
          desired[t.nid] = key;
          list.push(buildNativeNotification(t, due, key, channelOk, exactOk, actionsOk));
        });

        // Daily notices: "N tasks due tomorrow" the evening before and "N tasks due today" in the morning.
        var dates = {};
        tasks.forEach(function (t) { if (!t.done && t.date && isDateString(t.date)) dates[t.date] = true; });
        Object.keys(dates).sort().slice(0, 60).forEach(function (d) {
          ['tomorrow', 'today'].forEach(function (kind) {
            var at = digestAt(d, kind);
            if (muted || at <= now + 2000) return;
            var info = digestText(d, kind);
            if (!info) return;
            var id = DIGEST_BASE + 1 + dayNumber(d) * 2 + (kind === 'today' ? 1 : 0);
            var key = ['digest', d, kind, kind === 'today' ? digestTimes.morning : digestTimes.evening, info.title, info.body].join('|');
            desired[id] = key;
            var n = {
              id: id, title: info.title, body: info.body,
              schedule: { at: new Date(at), allowWhileIdle: true },
              smallIcon: 'ic_stat_todo', iconColor: '#3B6CF6',
              extra: { key: key, digest: d },
              isExactNotification: exactOk
            };
            if (channelOk) n.channelId = CHANNEL_ID;
            list.push(n);
          });
        });

        var pendingKeys = {};
        var cancelList = [];
        pending.forEach(function (n) {
          pendingKeys[n.id] = n.extra && n.extra.key;
          if (!(n.id in desired) || desired[n.id] !== pendingKeys[n.id]) cancelList.push({ id: n.id });
        });
        var scheduleList = list.filter(function (n) { return pendingKeys[n.id] !== n.extra.key; });

        var step = cancelList.length ? LN.cancel({ notifications: cancelList }) : Promise.resolve();
        return step.then(function () {
          return scheduleList.length ? LN.schedule({ notifications: scheduleList }) : null;
        });
      });
    });
  }

  // ---------- Notifications ----------
  // Reminders come from the Android app, through the phone's own alarm system. The web version has no
  // notifications: it only shows the messages inside the page while it is open.

  // The bell switch in the top corner. It is ON when the phone allows notifications for the app and you have not
  // turned them off here. Turning it off keeps the permission but stops the app from sending alerts
  // (the phone's alarms are cancelled); turning it on again re-schedules them.
  var NOTIFY_OFF_KEY = 'todo-notify-off';
  var notifyToggle = document.getElementById('notify-toggle');

  function notifyMuted() {
    try { return localStorage.getItem(NOTIFY_OFF_KEY) === '1'; } catch (e) { return false; }
  }
  function setNotifyMuted(muted) {
    try {
      if (muted) localStorage.setItem(NOTIFY_OFF_KEY, '1');
      else localStorage.removeItem(NOTIFY_OFF_KEY);
    } catch (e) { /* the choice just will not be remembered */ }
  }

  // 'granted' | 'denied' | 'default' (not asked yet) | 'unsupported' (web) | 'error'
  function notifyPermission() {
    if (!isNativeApp) return Promise.resolve('unsupported');
    return LN.checkPermissions().then(function (p) {
      var d = p && p.display;
      return d === 'granted' ? 'granted' : (d === 'denied' ? 'denied' : 'default');
    }, function () { return 'error'; });
  }

  function refreshNotifyStatus() {
    if (!notifyToggle) return Promise.resolve();
    return notifyPermission().then(function (p) {
      var on = p === 'granted' && !notifyMuted();
      notifyToggle.setAttribute('aria-checked', on ? 'true' : 'false');
      notifyToggle.classList.toggle('is-on', on);
      notifyToggle.disabled = p === 'unsupported';
      notifyToggle.dataset.state = lastNotifyError ? 'error' : p;
      notifyToggle.title = lastNotifyError ? 'Notifications: problem (' + lastNotifyError + ')'
        : on ? 'Notifications are on. Tap to turn them off.'
        : p === 'denied' ? 'Notifications are blocked in your phone settings.'
        : p === 'unsupported' ? 'Notifications work in the Android app.'
        : 'Notifications are off. Tap to turn them on.';
    });
  }

  // When the phone no longer shows its permission box, the only way is its settings screen.
  // One message with an "Open settings" button; it replaces any earlier copy instead of piling up.
  var MANUAL_SETTINGS_TEXT = 'Android will not show the permission box again. Open your phone’s Settings → Apps → Cheqlist → Notifications, turn them on, then come back.';
  var waitingForSettings = false;

  function removeBlockedBanner() {
    dropBanner(document.getElementById('notify-help'));
  }

  function openPhoneNotificationSettings(onFail) {
    waitingForSettings = true;
    var failed = function () { waitingForSettings = false; onFail(); };
    try { AppSettings.openNotificationSettings().catch(failed); } catch (e) { failed(); }
  }

  function showBlockedBanner() {
    var actions = [];
    var text;
    var box;
    if (isNativeApp && AppSettings) {
      text = 'Turn them on in your phone settings: tap Open settings, switch Notifications on, then come back.';
      actions.push(bannerButton('Open settings', true, function () {
        openPhoneNotificationSettings(function () {
          var t = box.querySelector('.banner-text');
          if (t) t.textContent = MANUAL_SETTINGS_TEXT;
          var row = box.querySelector('.banner-actions');
          if (row) row.remove();
        });
      }));
    } else {
      text = MANUAL_SETTINGS_TEXT;
    }
    box = addBanner({ tone: 'warn', icon: 'bellOff', id: 'notify-help', key: 'notify-help', first: true, title: 'Notifications are off', text: text, actions: actions });
  }

  // Back from the phone's settings screen: if notifications were switched on there, switch the bell on too.
  function handleSettingsReturn() {
    if (!waitingForSettings) return;
    notifyPermission().then(function (p) {
      if (p !== 'granted') return;
      waitingForSettings = false;
      setNotifyMuted(false);
      removeBlockedBanner();
      if (isNativeApp) askExactAlarms();
      return notifyChanged();
    });
  }

  function notifyChanged() {
    scheduleNativeSync();
    return refreshNotifyStatus();
  }

  // Runs only when you tap the switch. The app never asks on its own.
  function onNotifyToggle() {
    notifyPermission().then(function (p) {
      if (p === 'granted') {
        var turnOff = !notifyMuted();
        setNotifyMuted(turnOff);
        if (!turnOff && isNativeApp) askExactAlarms();
        return notifyChanged();
      }
      if (p === 'unsupported') { toast('Notifications work in the Android app. Alerts still appear inside this page while it is open.', 'info'); return refreshNotifyStatus(); }
      // Not asked yet, or denied before: always ask again. If the phone has stopped showing its permission box
      // (it only allows that a couple of times), the answer comes back "denied" at once and we explain where to turn it on.
      return requestNotificationPermission();
    });
  }

  function afterPermissionAnswer(result) {
    if (result === 'granted') {
      setNotifyMuted(false);
      if (isNativeApp) askExactAlarms();
    } else if (result === 'denied') {
      showBlockedBanner();
    }
    return notifyChanged();
  }

  function requestNotificationPermission() {
    if (!isNativeApp) return Promise.resolve();
    return LN.requestPermissions().then(function (r) {
      return afterPermissionAnswer(r && r.display);
    }, function (e) {
      lastNotifyError = errText(e);
      return refreshNotifyStatus();
    });
  }

  // Android 12+ can switch exact alarms off per app; if so, ask once (it opens the phone's own setting).
  function askExactAlarms() {
    exactAlarmsAllowed().then(function (ok) {
      if (ok) return null;
      return LN.changeExactNotificationSetting().then(scheduleNativeSync, function () { /* alerts may arrive a little late */ });
    });
  }

  if (notifyToggle) notifyToggle.addEventListener('click', onNotifyToggle);

  // "Phone notification settings": opens Android's own settings screen for the app (where the permission lives).
  var phoneNotifyBtn = document.getElementById('phone-notify-settings');
  if (phoneNotifyBtn && isNativeApp && AppSettings && typeof AppSettings.openNotificationSettings === 'function') {
    phoneNotifyBtn.hidden = false;
    phoneNotifyBtn.addEventListener('click', function () {
      openPhoneNotificationSettings(function () { toast(MANUAL_SETTINGS_TEXT, 'info'); });
    });
  }

  // ---------- Light / dark theme ----------
  // 'auto' follows the phone's setting; 'light' and 'dark' override it. The choice is remembered.
  var THEME_KEY = 'todo-theme';
  var SystemBars = null;
  try { if (isNativeApp) SystemBars = window.Capacitor.registerPlugin('SystemBars'); } catch (e) { SystemBars = null; }
  var themeChoice = 'auto';
  var themeMedia = null;
  try { themeMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null; } catch (e) { themeMedia = null; }

  function effectiveTheme() {
    if (themeChoice === 'light' || themeChoice === 'dark') return themeChoice;
    return themeMedia && themeMedia.matches ? 'dark' : 'light';
  }

  function applyTheme() {
    var root = document.documentElement;
    if (themeChoice === 'auto') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', themeChoice);

    var dark = effectiveTheme() === 'dark';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0b0f1c' : '#eef1fa');
    // Android app: make the status-bar icons readable on the chosen background.
    if (SystemBars) {
      try { SystemBars.setStyle({ style: dark ? 'DARK' : 'LIGHT' }).catch(function () { /* cosmetic only */ }); } catch (e) { /* ignore */ }
    }
    Array.prototype.forEach.call(document.querySelectorAll('#theme-switch button'), function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-theme-choice') === themeChoice ? 'true' : 'false');
    });
  }

  function setTheme(choice) {
    themeChoice = (choice === 'light' || choice === 'dark') ? choice : 'auto';
    try { localStorage.setItem(THEME_KEY, themeChoice); } catch (e) { /* the choice just will not be remembered */ }
    if (Prefs) { try { Prefs.set({ key: THEME_KEY, value: themeChoice }).catch(function () { /* ignore */ }); } catch (e) { /* ignore */ } }
    applyTheme();
  }

  function loadTheme() {
    var saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (e) { /* ignore */ }
    themeChoice = (saved === 'light' || saved === 'dark') ? saved : 'auto';
    applyTheme();
  }

  Array.prototype.forEach.call(document.querySelectorAll('#theme-switch button'), function (b) {
    b.addEventListener('click', function () { setTheme(b.getAttribute('data-theme-choice')); });
  });
  if (themeMedia && themeMedia.addEventListener) {
    themeMedia.addEventListener('change', function () { if (themeChoice === 'auto') applyTheme(); });
  }

  // ---------- Pages: Tasks and Settings (swipe from right to left, or tap the gear) ----------
  // Both pages sit side by side in a row that snaps. The page that is off screen is switched off (inert) so the keyboard,
  // screen readers and the Tab key only see the page you are on. The phone's Back button returns from Settings to Tasks.
  var pager = document.getElementById('pager');
  var pageEls = [document.getElementById('page-tasks'), document.getElementById('page-settings')];
  var dotEls = Array.prototype.slice.call(document.querySelectorAll('.pager-dot'));
  var currentPage = 0;

  function pageNow() {
    var w = pager.clientWidth || 1;
    return Math.max(0, Math.min(pageEls.length - 1, Math.round(pager.scrollLeft / w)));
  }
  function showPageState(i) {
    pageEls.forEach(function (p, n) {
      if (!p) return;
      if (n === i) { p.removeAttribute('inert'); p.removeAttribute('aria-hidden'); }
      else { p.setAttribute('inert', ''); p.setAttribute('aria-hidden', 'true'); }
    });
    dotEls.forEach(function (d, n) {
      d.classList.toggle('is-active', n === i);
      if (n === i) d.setAttribute('aria-current', 'page'); else d.removeAttribute('aria-current');
    });
  }
  function goToPage(i, instant) {
    i = Math.max(0, Math.min(pageEls.length - 1, i));
    var left = i * pager.clientWidth;
    showPageState(i); // switch the target on first so it can be seen and reached straight away
    try {
      if (instant || !motionAllowed() || typeof pager.scrollTo !== 'function') pager.scrollLeft = left;
      else pager.scrollTo({ left: left, behavior: 'smooth' });
    } catch (e) { pager.scrollLeft = left; }
  }
  function onPageChanged(i) {
    if (i === currentPage) return;
    currentPage = i;
    showPageState(i);
    if (i === 1) { dismissHint(); if (window.__bounceSettingsTitle) window.__bounceSettingsTitle(false); }
    else if (window.__playHeroIntro) window.__playHeroIntro();
    // keep the phone's Back button in step: Settings is one step "forward"
    try {
      if (i === 1) { if (!(history.state && history.state.cheqPage === 1)) history.pushState({ cheqPage: 1 }, ''); }
      else if (history.state && history.state.cheqPage === 1) history.back();
    } catch (e) { /* history not available: Back simply leaves the app as before */ }
  }
  if (pager && pageEls[0] && pageEls[1]) {
    try { if (history.state && history.state.cheqPage === 1) history.replaceState(null, ''); } catch (e) { /* ignore */ }
    var pageTicking = false;
    pager.addEventListener('scroll', function () {
      if (pageTicking) return;
      pageTicking = true;
      requestAnimationFrame(function () { pageTicking = false; onPageChanged(pageNow()); });
    }, { passive: true });
    window.addEventListener('popstate', function () {
      if (currentPage === 1 && !(history.state && history.state.cheqPage === 1)) goToPage(0);
    });
    window.addEventListener('resize', function () { pager.scrollLeft = currentPage * pager.clientWidth; });
    document.getElementById('open-settings').addEventListener('click', function () { goToPage(1); });
    document.getElementById('back-to-tasks').addEventListener('click', function () { goToPage(0); });
    dotEls.forEach(function (d) { d.addEventListener('click', function () { goToPage(Number(d.getAttribute('data-goto')) || 0); }); });
    pager.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && currentPage === 1 && !document.querySelector('.voice-root:not([hidden]), .sheet-root:not([hidden])')) goToPage(0);
    });
    showPageState(0);
  }

  // ---------- Settings: the times of the two daily notices ----------
  function showDigestTimes() {
    var ev = document.getElementById('digest-evening-value'), mo = document.getElementById('digest-morning-value');
    if (ev) ev.textContent = formatTime12(digestTimes.evening);
    if (mo) mo.textContent = formatTime12(digestTimes.morning);
  }
  showDigestTimes();
  [['evening', 'Evening notice', 'The evening before a due day, you hear how many tasks are due tomorrow.', DIGEST_EVENING_KEY],
   ['morning', 'Morning notice', 'On the day itself, you hear how many tasks are due today.', DIGEST_MORNING_KEY]].forEach(function (d) {
    var btn = document.getElementById('digest-' + d[0]);
    if (!btn) return;
    btn.addEventListener('click', function () {
      picker.open({
        kind: 'time', title: d[1], sub: d[2], value: digestTimes[d[0]],
        onPick: function (v) {
          digestTimes[d[0]] = v;
          try { localStorage.setItem(d[3], v); } catch (e) { /* the time still applies until the app closes */ }
          showDigestTimes();
          toast(d[1] + ' will arrive at ' + formatTime12(v) + '.', 'info');
          scheduleNativeSync(); // re-sets the phone alarms with the new time
        }
      });
    });
  });

  // ---------- Settings title: a small bounce every time it is tapped ----------
  var setTitle = document.getElementById('set-title');
  if (setTitle) {
    var titleText = setTitle.textContent;
    setTitle.setAttribute('aria-label', titleText);
    setTitle.textContent = '';
    // the same logo as on the Tasks page, with the same effects
    var setLogo = null;
    var srcLogo = document.querySelector('#hero-day .brand-logo');
    if (srcLogo) {
      setLogo = srcLogo.cloneNode(true);
      setLogo.setAttribute('class', 'brand-logo');
      setTitle.appendChild(setLogo);
    }
    var setLogoEffects = ['l-pop', 'l-spin', 'l-draw'];
    var setLogoLast = -1;
    var setLogoTimer = null;
    var playSetLogo = function (random) {
      if (!setLogo || !motionAllowed()) return;
      setLogoEffects.forEach(function (c) { setLogo.classList.remove(c); });
      void setLogo.getBoundingClientRect();
      var i = 0; // arriving on the page always pops; a tap picks one at random
      if (random === true) {
        i = Math.floor(Math.random() * (setLogoEffects.length - 1));
        if (setLogoLast >= 0 && i >= setLogoLast) i++;
        setLogoLast = i;
      }
      setLogo.classList.add(setLogoEffects[i]);
      clearTimeout(setLogoTimer);
      setLogoTimer = setTimeout(function () { setLogoEffects.forEach(function (c) { setLogo.classList.remove(c); }); }, 1100);
    };
    titleText.split('').forEach(function (ch, n) {
      var sp = el('span', 'set-letter');
      sp.setAttribute('aria-hidden', 'true');
      sp.textContent = ch;
      sp.style.setProperty('--i', String(n));
      setTitle.appendChild(sp);
    });
    var titleTimer = null;
    var setEffects = ['bounce', 'b-wave', 'b-flip', 'b-jelly'];
    var setLast = -1;
    var bounceTitle = function (random) {
      if (!motionAllowed()) return;
      setEffects.forEach(function (c) { setTitle.classList.remove(c); });
      void setTitle.offsetWidth;
      var cls = 'bounce'; // arriving on the page always hops; a tap picks any effect at random
      if (random === true) {
        var i = Math.floor(Math.random() * (setEffects.length - 1));
        if (setLast >= 0 && i >= setLast) i++;
        setLast = i;
        cls = setEffects[i];
      }
      setTitle.classList.add(cls);
      if (random !== true) playSetLogo(false);
      clearTimeout(titleTimer);
      titleTimer = setTimeout(function () { setEffects.forEach(function (c) { setTitle.classList.remove(c); }); }, 1200);
    };
    setTitle.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('.brand-logo')) playSetLogo(true);
      else bounceTitle(true);
    });
    setTitle.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); bounceTitle(true); } });
    window.__bounceSettingsTitle = bounceTitle;
  }

  // ---------- First-time tip: where the Settings page is ----------
  var HINT_KEY = 'cheq-hint-seen';
  var hintEl = document.getElementById('swipe-hint');
  function hintSeen() { try { return localStorage.getItem(HINT_KEY) === '1'; } catch (e) { return false; } }
  function dismissHint() {
    try { localStorage.setItem(HINT_KEY, '1'); } catch (e) { /* ignore */ }
    if (hintEl) hintEl.hidden = true;
    var app = document.querySelector('#page-tasks .app');
    if (app) app.classList.remove('nudge');
  }
  if (hintEl && !hintSeen()) {
    setTimeout(function () {
      if (hintSeen() || currentPage !== 0 || document.querySelector('.voice-root:not([hidden]), .sheet-root:not([hidden])')) return;
      hintEl.hidden = false;
      var app = document.querySelector('#page-tasks .app');
      if (app && motionAllowed()) app.classList.add('nudge');
    }, 1800);
    document.getElementById('swipe-hint-ok').addEventListener('click', dismissHint);
  }

  // ---------- Android app: "update available" notice ----------
  // The app cannot install updates silently (Android requires you to tap Install), but it can tell you.
  // On open it asks GitHub (public information, no login or key) whether a newer build was released.
  var UPDATE_OWNER = 'praneethiscool1';
  var UPDATE_REPO = UPDATE_OWNER + '/Cheqlist';
  // Downloads are only accepted from this GitHub account's release pages. (Checking the account, not the
  // repository name, means renaming the repository again does not break update checks.)
  var UPDATE_URL_PREFIX = 'https://github.com/' + UPDATE_OWNER + '/';
  var RESUME_CHECK_MS = 10 * 60 * 1000; // when the app is brought back from the background, at most every 10 minutes
  var currentBuild = parseInt(window.APP_BUILD, 10) || 0;
  var VERSION_OFFSET = 3; // the name people see is 1.<build - 3>; the build number itself only goes up


  function updateInfoFromRelease(data) {
    if (!data || typeof data.tag_name !== 'string') return null;
    var m = /^android-v(\d+)$/.exec(data.tag_name);
    if (!m) return null;
    var asset = null;
    (data.assets || []).forEach(function (a) {
      if (!asset && a && typeof a.browser_download_url === 'string' && /\.apk$/.test(a.browser_download_url) &&
          a.browser_download_url.indexOf(UPDATE_URL_PREFIX) === 0 &&
          a.browser_download_url.indexOf('/releases/download/') !== -1) asset = a.browser_download_url;
    });
    return asset ? { build: parseInt(m[1], 10), url: asset, notes: typeof data.body === 'string' ? data.body : '', date: typeof data.published_at === 'string' ? data.published_at : '' } : null;
  }

  // "24 October 2026" in the phone's own time zone, from an ISO timestamp. '' when the value is not a real date.
  function formatLongDate(iso) {
    var d = new Date(iso);
    if (typeof iso !== 'string' || isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  }
  function setDateLine(id, prefix, iso) {
    var p = document.getElementById(id);
    if (!p) return;
    var text = formatLongDate(iso);
    p.textContent = text ? prefix + text : '';
    p.hidden = !text;
  }

  // Release notes are plain lines ("- something changed"). They are shown as text, never as HTML.
  function renderNotes(listEl, text) {
    listEl.textContent = '';
    String(text || '').split('\n').map(function (l) { return l.replace(/^\s*[-\u2022*]\s*/, '').trim(); })
      .filter(function (l) { return l; }).slice(0, 6).forEach(function (line) {
        var li = el('li');
        li.textContent = line.length > 160 ? line.slice(0, 159) + '\u2026' : line;
        listEl.appendChild(li);
      });
    listEl.hidden = !listEl.firstChild;
  }

  // The Updates section card for a newer version.
  function showUpdateDetails(info) {
    var box = document.getElementById('update-new');
    if (!box) return;
    document.getElementById('update-new-title').textContent = 'Version 1.' + Math.max(0, info.build - VERSION_OFFSET) + ' is available';
    setDateLine('update-new-date', 'Released ', info.date);
    renderNotes(document.getElementById('notes-new'), info.notes);
    var dl = document.getElementById('update-download');
    dl.href = info.url;
    if (!dl.dataset.wired) {
      dl.dataset.wired = '1';
      dl.addEventListener('click', function (e) { e.preventDefault(); startUpdateDownload(dl); });
    }
    box.hidden = false;
  }

  // Download: always exactly one download, and always of the newest release. The link itself never navigates
  // (so the phone cannot start a second download); instead the newest release is asked for once more and its
  // file is opened in the phone's browser a single time. Taps while that is in progress are ignored.
  var downloadBusy = false;
  var latestKnown = null;
  function openDownload(url) {
    if (typeof url !== 'string' || url.indexOf(UPDATE_URL_PREFIX) !== 0 || url.indexOf('/releases/download/') === -1) {
      setUpdateMessage('That download link did not look right, so it was not opened.', true);
      return;
    }
    function viaPage() { try { window.open(url, '_system'); } catch (e) { window.location.href = url; } }
    if (AppSettings && AppSettings.openUrl) {
      try { AppSettings.openUrl({ url: url }).catch(viaPage); } catch (e) { viaPage(); }
    } else viaPage();
  }
  function startUpdateDownload(button) {
    if (downloadBusy) return;
    downloadBusy = true;
    if (button) button.classList.add('is-busy');
    function done() { setTimeout(function () { downloadBusy = false; if (button) button.classList.remove('is-busy'); }, 4000); }
    function go(info) { openDownload(info.url); setUpdateMessage('Download started: open the file when it finishes and tap Install.', false); done(); }
    var fallback = latestKnown;
    if (typeof fetch !== 'function') { if (fallback) go(fallback); else done(); return; }
    fetch('https://api.github.com/repos/' + UPDATE_REPO + '/releases/latest', { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) {
        var info = updateInfoFromRelease(data);
        if (!info) throw new Error('no release');
        if (info.build <= currentBuild) { setUpdateMessage('Updates checked. You already have the latest version.', false); done(); return; }
        latestKnown = info;
        go(info);
      })
      .catch(function () {
        // GitHub's web API may refuse while the plain release page still answers: ask that one before giving up.
        probeLatestRelease().then(function (info) {
          if (info.build <= currentBuild) { setUpdateMessage('Updates checked. You already have the latest version.', false); done(); return; }
          latestKnown = info;
          go(info);
        }, function () {
          if (fallback) go(fallback);
          else { setUpdateMessage('Could not reach GitHub to start the download. Try again.', true); done(); }
        });
      });
  }

  function showUpdateBanner(info) {
    showUpdateDetails(info);
    dropBanner(document.getElementById('update-banner'));
    var link = el('a', 'banner-btn is-primary banner-link');
    link.href = info.url;
    link.textContent = 'Download';
    link.addEventListener('click', function (e) { e.preventDefault(); startUpdateDownload(link); });
    var box;
    var later = bannerButton('Later', false, function () { dropBanner(box); });
    box = addBanner({
      tone: 'update', id: 'update-banner', key: 'update', first: true, dismissible: false,
      title: 'Update available',
      text: 'Download it, open the file and tap Install. Your tasks stay.',
      actions: [link, later]
    });
  }

  var updateMsg = document.getElementById('update-msg');
  function setUpdateMessage(text, isError) {
    if (!updateMsg) return;
    updateMsg.textContent = text;
    updateMsg.classList.toggle('is-error', isError === true);
    updateMsg.classList.toggle('is-note', isError === 'note');
    updateMsg.classList.toggle('is-ok', !!text && !isError);
  }

  // Asks GitHub for the newest release every time the app is opened (and when it comes back from the
  // background, at most every 10 minutes). A newer version shows the notice at the top every time until installed.
  var lastUpdateCheck = 0;

  // GitHub's release API allows only 60 anonymous requests an hour per network address, and a phone on mobile data
  // shares that address with many others. The plain "latest release" web page has no such limit: the app asks the
  // phone to read where it redirects to (it ends in the release tag, "android-v123") and builds the download link from that.
  function probeLatestRelease() {
    if (!AppSettings || typeof AppSettings.latestTag !== 'function') return Promise.reject(new Error('no probe'));
    return AppSettings.latestTag({ url: 'https://github.com/' + UPDATE_REPO + '/releases/latest' }).then(function (r) {
      var tag = r && r.tag;
      var m = /^android-v(\d+)$/.exec(typeof tag === 'string' ? tag : '');
      if (!m) throw new Error('no release tag');
      return { build: parseInt(m[1], 10), url: 'https://github.com/' + UPDATE_REPO + '/releases/download/' + tag + '/cheqlist.apk', notes: '', date: '' };
    });
  }

  function applyLatestRelease(info) {
    updateRetries = 0;
    if (info.build <= currentBuild) {
      setUpdateMessage('Updates checked. You have the latest version' + (window.APP_VERSION ? ' (' + window.APP_VERSION + ')' : '') + '.', false);
      return;
    }
    latestKnown = info;
    showUpdateBanner(info);
    setUpdateMessage('A newer version is available.', false);
  }

  function checkForUpdate() {
    if (!isNativeApp || !currentBuild || typeof fetch !== 'function') return;
    lastUpdateCheck = Date.now();
    setUpdateMessage('Checking for updates\u2026', false);
    fetch('https://api.github.com/repos/' + UPDATE_REPO + '/releases/latest', { headers: { Accept: 'application/vnd.github+json' } })
      .then(function (r) { if (!r.ok) { var err = new Error('HTTP ' + r.status); err.status = r.status; throw err; } return r.json(); })
      .then(function (data) {
        var info = updateInfoFromRelease(data);
        if (!info) { setUpdateMessage('Could not read the latest release.', true); return; }
        applyLatestRelease(info);
      }, function (e) {
        // The web API said no (a limit, or no connection): try the plain release page before reporting a problem.
        return probeLatestRelease().then(applyLatestRelease, function () { throw e; });
      })
      .catch(function (e) {
        var missing = e && e.status === 404;
        setUpdateMessage(describeUpdateError(e), missing ? 'note' : true);
        if (missing) return; // a missing release will not appear by retrying
        // Try again by itself a little later (30 s, then 2 min), without any button.
        if (!(updateRetries >= 2)) {
          var wait = !updateRetries ? 30000 : 120000;
          updateRetries = (updateRetries || 0) + 1;
          setTimeout(checkForUpdate, wait);
        }
      });
  }

  var updateRetries = 0;
  // Says what really went wrong, so a limit on GitHub's side is not mistaken for a missing connection.
  function describeUpdateError(e) {
    var s = e && e.status;
    if (s === 403 || s === 429) return 'GitHub is limiting update checks from your network right now (HTTP ' + s + '). The app will try again by itself.';
    if (s === 404) return 'No published release found, so there is nothing to check yet. If the GitHub repository is private, make it public so the app can see releases (HTTP 404).';
    if (s) return 'GitHub answered with an error (HTTP ' + s + '). The app will try again by itself.';
    return 'Could not reach GitHub to check for updates (' + errText(e) + '). The app will try again by itself.';
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && Date.now() - lastUpdateCheck > RESUME_CHECK_MS) checkForUpdate();
  });

  // ---------- Backup and restore ----------
  var backupCopy = document.getElementById('backup-copy');
  var backupText = document.getElementById('backup-text');
  var backupRestore = document.getElementById('backup-restore');
  var backupMsg = document.getElementById('backup-msg');
  var backupConfirm = document.getElementById('backup-confirm');
  var backupConfirmText = document.getElementById('backup-confirm-text');
  var backupConfirmYes = document.getElementById('backup-confirm-yes');
  var backupConfirmNo = document.getElementById('backup-confirm-no');
  var pendingRestore = null;

  function setBackupMessage(message, isError) {
    backupMsg.textContent = message;
    backupMsg.classList.toggle('is-error', !!isError);
    backupMsg.classList.toggle('is-ok', !!message && !isError);
  }

  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

  function makeBackupText() {
    return JSON.stringify({ app: 'todo-checklist', version: 2, exportedAt: new Date().toISOString(), tasks: tasks });
  }

  if (backupCopy) {
    backupCopy.addEventListener('click', function () {
      var text = makeBackupText();
      function fallback() {
        backupText.value = text;
        backupText.focus();
        backupText.select();
        setBackupMessage('Could not copy automatically. The backup is in the box below: select it all and copy it.', true);
      }
      try {
        navigator.clipboard.writeText(text).then(function () {
          setBackupMessage('Backup copied (' + tasks.length + ' tasks). Paste it somewhere safe, or into the other app to move your tasks.', false);
        }, fallback);
      } catch (e) {
        fallback();
      }
    });

    backupRestore.addEventListener('click', function () {
      var raw = backupText.value.trim();
      pendingRestore = null;
      backupConfirm.hidden = true;
      if (!raw) { setBackupMessage('Paste a backup into the box first.', true); return; }

      var data;
      try { data = JSON.parse(raw); } catch (e) { setBackupMessage('That is not a valid backup. Paste the whole text from “Copy backup”.', true); return; }
      if (data && !Array.isArray(data) && Array.isArray(data.tasks)) data = data.tasks;
      if (!Array.isArray(data)) { setBackupMessage('That is not a valid backup. Paste the whole text from “Copy backup”.', true); return; }

      var restored = normalizeTasks(data);
      if (!restored.length && data.length) { setBackupMessage('No usable tasks were found in that backup.', true); return; }
      pendingRestore = restored;
      backupConfirmText.textContent = tasks.length
        ? 'Replace your ' + plural(tasks.length, 'current task') + ' with the ' + plural(restored.length, 'task') + ' in this backup?'
        : 'Restore ' + plural(restored.length, 'task') + ' from this backup?';
      backupConfirmYes.textContent = tasks.length ? 'Replace' : 'Restore';
      backupConfirm.hidden = false;
      setBackupMessage('', false);
    });

    backupConfirmNo.addEventListener('click', function () {
      pendingRestore = null;
      backupConfirm.hidden = true;
    });

    backupConfirmYes.addEventListener('click', function () {
      if (!pendingRestore) return;
      var now = Date.now();
      // Reminders that already passed were handled before the backup was made: do not announce them again.
      pendingRestore.forEach(function (t) {
        var dm = deadlineMs(t);
        if (!isNaN(dm) && dm <= now) t.notified = true;
      });
      tasks = pendingRestore;
      autoSortAll();
      pendingRestore = null;
      backupConfirm.hidden = true;
      backupText.value = '';
      saveTasks();
      renderAll();
      setBackupMessage('Restored ' + plural(tasks.length, 'task') + '.', false);
    });
  }

  // ---------- Backup file (and the weekly automatic one) ----------
  // The Android app saves a small .json file in the phone's Downloads folder, which stays even if the app is
  // uninstalled. "Restore from file" reads such a file back (it goes through the same "Replace?" question as pasting).
  var backupFileBtn = document.getElementById('backup-file');
  var backupLoadBtn = document.getElementById('backup-load');
  var backupPick = document.getElementById('backup-pick');
  var autoBox = document.getElementById('auto-backup-box');
  var autoToggle = document.getElementById('auto-backup-toggle');
  var backupLast = document.getElementById('backup-last');

  function lastBackupInfo() {
    try {
      var o = JSON.parse(localStorage.getItem(LAST_BACKUP_KEY) || 'null');
      return o && typeof o.at === 'number' && typeof o.name === 'string' ? o : null;
    } catch (e) { return null; }
  }
  function autoBackupOn() {
    try { return localStorage.getItem(AUTO_BACKUP_OFF_KEY) !== '1'; } catch (e) { return true; }
  }
  function canSaveBackupFile() {
    return !!(isNativeApp && AppSettings && typeof AppSettings.saveBackup === 'function');
  }
  function paintBackupInfo() {
    if (autoToggle) {
      var on = autoBackupOn();
      autoToggle.setAttribute('aria-checked', on ? 'true' : 'false');
      autoToggle.classList.toggle('is-on', on);
    }
    if (!backupLast) return;
    if (!canSaveBackupFile()) { backupLast.hidden = true; return; }
    var last = lastBackupInfo();
    backupLast.hidden = false;
    backupLast.textContent = last
      ? 'Last backup file: ' + (formatLongDate(new Date(last.at).toISOString()) || '') + ' (' + last.name + ' in Downloads).'
      : 'No backup file saved yet.';
  }

  // Saves the tasks as a file. Returns a promise of true/false. `manual` = the person pressed the button (so say what happened).
  function saveBackupFile(manual) {
    if (!tasks.length) {
      if (manual) setBackupMessage('There are no tasks to back up yet.', true);
      return Promise.resolve(false);
    }
    var text = makeBackupText();
    var name = 'Cheqlist-backup-' + todayString() + '.json';
    if (canSaveBackupFile()) {
      return AppSettings.saveBackup({ name: name, text: text }).then(function () {
        try { localStorage.setItem(LAST_BACKUP_KEY, JSON.stringify({ at: Date.now(), name: name, count: tasks.length })); } catch (e) { /* ignore */ }
        paintBackupInfo();
        if (manual) setBackupMessage('Saved ' + name + ' in your Downloads folder (' + plural(tasks.length, 'task') + ').', false);
        else toast('Weekly backup saved to your Downloads folder.', 'info');
        return true;
      }, function (e) {
        if (manual) setBackupMessage('Could not save the backup file (' + errText(e) + '). Use "Copy backup" instead.', true);
        return false;
      });
    }
    try { // the web version: an ordinary file download
      var blob = new Blob([text], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      setBackupMessage('Backup file downloaded (' + plural(tasks.length, 'task') + ').', false);
    } catch (e) {
      setBackupMessage('Could not make a file here. Use "Copy backup" instead.', true);
    }
    return Promise.resolve(true);
  }

  var autoBackupBusy = false;
  var lastAutoTry = 0;
  function maybeAutoBackup() {
    if (!canSaveBackupFile() || !booted || !autoBackupOn() || !tasks.length || autoBackupBusy) return;
    var now = Date.now();
    var last = lastBackupInfo();
    if (last && now - last.at < BACKUP_EVERY_MS) return;
    if (now - lastAutoTry < 3600000) return; // after a failure, try again at most once an hour
    lastAutoTry = now;
    autoBackupBusy = true;
    saveBackupFile(false).then(function () { autoBackupBusy = false; }, function () { autoBackupBusy = false; });
  }

  if (backupFileBtn) backupFileBtn.addEventListener('click', function () { saveBackupFile(true); });
  if (autoBox && canSaveBackupFile()) {
    autoBox.hidden = false;
    autoToggle.addEventListener('click', function () {
      try {
        if (autoBackupOn()) localStorage.setItem(AUTO_BACKUP_OFF_KEY, '1'); else localStorage.removeItem(AUTO_BACKUP_OFF_KEY);
      } catch (e) { /* the choice just will not be remembered */ }
      paintBackupInfo();
      maybeAutoBackup();
    });
  }
  if (backupLoadBtn && backupPick) {
    backupLoadBtn.addEventListener('click', function () { backupPick.value = ''; backupPick.click(); });
    backupPick.addEventListener('change', function () {
      var file = backupPick.files && backupPick.files[0];
      if (!file) return;
      if (file.size > 5 * 1024 * 1024) { setBackupMessage('That file is too big to be a backup.', true); return; }
      var reader = new FileReader();
      reader.onload = function () {
        backupText.value = String(reader.result || '');
        backupRestore.click();
      };
      reader.onerror = function () { setBackupMessage('Could not read that file.', true); };
      reader.readAsText(file);
    });
  }
  paintBackupInfo();

  // ---------- Offline support (web only) ----------
  if (!isNativeApp && 'serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').then(function () {
        return navigator.serviceWorker.ready;
      }).then(refreshNotifyStatus).catch(function () {
        // Not available (for example, the page was opened as a plain file). The app still works.
      });
    });
  }

  function onNativeAction(ev) {
    var kind = ev && SNOOZE_ACTIONS[ev.actionId];
    if (!kind) return; // tapping the notification itself just opens the app
    var extra = ev.notification && ev.notification.extra;
    var task = extra && typeof extra.taskId === 'string' ? findTask(extra.taskId) : null;
    if (!task) return;
    var r = snoozeTask(task, kind);
    if (r) toast(snoozedText(r), 'info');
  }

  // ---------- Start ----------
  // Android app: if the app's own storage was ever emptied but the native copy is still there, restore it first.
  function restoreFromNativeStore() {
    if (!Prefs) return Promise.resolve();
    var timeout = new Promise(function (resolve) { setTimeout(resolve, 2000); });
    var restoreTheme = Prefs.get({ key: THEME_KEY }).then(function (r) {
      var existing = null;
      try { existing = localStorage.getItem(THEME_KEY); } catch (e) { /* ignore */ }
      if (!existing && r && r.value) { try { localStorage.setItem(THEME_KEY, r.value); } catch (e) { /* ignore */ } }
    }).catch(function () { /* default theme */ });
    var restore = restoreTheme.then(function () { return Prefs.get({ key: STORAGE_KEY }); }).then(function (r) {
      var existing = null;
      try { existing = localStorage.getItem(STORAGE_KEY); } catch (e) { /* ignore */ }
      if (!existing && r && r.value) {
        try { localStorage.setItem(STORAGE_KEY, r.value); } catch (e) { /* ignore */ }
      }
    }).catch(function () { /* start with what is in localStorage */ });
    return Promise.race([restore, timeout]);
  }

  function start() {
    if (!canSort) document.body.classList.add('no-sort'); // reordering file missing: hide the grips
    loadTheme();
    renderedToday = todayString();
    tasks = loadTasks();
    autoSortAll();
    if (needsMigrationSave && tasks.length) saveTasks(); // stores the added fields for older tasks
    booted = true;
    if (!isNativeApp) { var notifyGroup = document.getElementById('set-notify'); if (notifyGroup) notifyGroup.hidden = true; } // reminders need the Android app
    renderDraftControls();
    renderAll();
    refreshNotifyStatus();
    checkReminders();
    scheduleNativeSync();
    if (LN) {
      ensureChannel();
      ensureActionTypes();
      // The Snooze buttons on a notification: the phone brings the app forward and hands over which button was pressed.
      try { LN.addListener('localNotificationActionPerformed', onNativeAction); } catch (e) { /* no buttons then */ }
    }
    pullWidgetToggles().then(function () { updateCarryBanner(); });
    maybeAutoBackup();
    var updatesEl = document.getElementById('updates');
    if (updatesEl && isNativeApp && window.APP_VERSION) {
      document.getElementById('app-version').textContent = 'Cheqlist ' + window.APP_VERSION;
      setDateLine('app-date', 'Updated ', window.APP_BUILT_AT);
      renderNotes(document.getElementById('notes-current'), window.APP_NOTES);
      updatesEl.hidden = false;
    }
    checkForUpdate();
  }

  // The opening screen hides itself with CSS; this only removes it from the page afterwards.
  setTimeout(function () { var s = document.getElementById('splash'); if (s && s.parentNode) s.parentNode.removeChild(s); }, 3200);

  renderedToday = todayString();
  if (isNativeApp) restoreFromNativeStore().then(start, start);
  else start();
})();
