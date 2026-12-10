package __PACKAGE__;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/** Small native helpers for the app: settings screens, the home-screen widget, backup files and the update check. */
@CapacitorPlugin(
        name = "AppSettings",
        permissions = { @Permission(strings = { "android.permission.RECORD_AUDIO" }, alias = "microphone") }
)
public class AppSettingsPlugin extends Plugin {

    private static final String BACKUP_PREFIX = "Cheqlist-backup-";
    private static final int BACKUPS_KEPT = 8;

    // ---------- Voice typing ----------
    // The app draws its own "Listening" screen. Here the phone's speech recogniser is used directly (this needs the
    // microphone permission, asked the first time). The events speechState / speechLevel / speechPartial feed the screen.
    // If the permission is refused, or the phone has no recogniser, the page falls back to listenSystem() below.

    private SpeechRecognizer recognizer;
    private PluginCall listenCall;
    private String lastPartial = "";
    private boolean cancelling = false;
    private long lastLevelAt = 0;

    @PluginMethod
    public void listen(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "micPermissionResult");
            return;
        }
        beginListening(call);
    }

    @PermissionCallback
    private void micPermissionResult(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) beginListening(call);
        else call.reject("permission_denied");
    }

    private void beginListening(final PluginCall call) {
        if (getActivity() == null || !SpeechRecognizer.isRecognitionAvailable(getContext())) {
            call.reject("no_recognizer");
            return;
        }
        if (listenCall != null) {
            call.reject("busy");
            return;
        }
        listenCall = call;
        lastPartial = "";
        cancelling = false;
        getActivity().runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    destroyRecognizer();
                    recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
                    recognizer.setRecognitionListener(new Listener());
                    Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                    intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
                    intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
                    intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
                    // Hints that let a short pause happen without cutting you off (the speech service may ignore them).
                    intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2500L);
                    intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 2000L);
                    recognizer.startListening(intent);
                } catch (Exception e) {
                    finishListen(null, "speech_failed");
                }
            }
        });
    }

    /** Stops recording and hands back what was heard so far (the result arrives as the answer to listen()). */
    @PluginMethod
    public void stopListening(final PluginCall call) {
        if (getActivity() == null) { call.resolve(); return; }
        getActivity().runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (recognizer != null) recognizer.stopListening();
                } catch (Exception e) {
                    finishListen(lastPartial, null);
                }
                call.resolve();
            }
        });
    }

    /** Throws away what was heard and closes the recogniser. listen() then resolves with empty text. */
    @PluginMethod
    public void cancelListening(final PluginCall call) {
        cancelling = true;
        if (getActivity() == null) { finishListen("", null); call.resolve(); return; }
        getActivity().runOnUiThread(new Runnable() {
            @Override
            public void run() {
                finishListen("", null);
                call.resolve();
            }
        });
    }

    private void destroyRecognizer() {
        if (recognizer != null) {
            try { recognizer.cancel(); } catch (Exception e) { /* already gone */ }
            try { recognizer.destroy(); } catch (Exception e) { /* already gone */ }
            recognizer = null;
        }
    }

    /** Ends the current listen() call exactly once: text answers it, an error code rejects it. */
    private void finishListen(String text, String errorCode) {
        PluginCall call = listenCall;
        listenCall = null;
        destroyRecognizer();
        if (call == null) return;
        if (errorCode != null) {
            call.reject(errorCode);
            return;
        }
        JSObject out = new JSObject();
        out.put("text", text == null ? "" : text);
        out.put("cancelled", cancelling);
        call.resolve(out);
    }

    private void sendState(String state) {
        JSObject o = new JSObject();
        o.put("state", state);
        notifyListeners("speechState", o);
    }

    private class Listener implements RecognitionListener {
        @Override public void onReadyForSpeech(Bundle params) { sendState("listening"); }
        @Override public void onBeginningOfSpeech() { sendState("hearing"); }
        @Override public void onBufferReceived(byte[] buffer) { }
        @Override public void onEndOfSpeech() { sendState("working"); }
        @Override public void onEvent(int eventType, Bundle params) { }

        @Override
        public void onRmsChanged(float rmsdB) {
            long now = System.currentTimeMillis();
            if (now - lastLevelAt < 90) return;
            lastLevelAt = now;
            float level = (rmsdB + 2f) / 12f;
            if (level < 0f) level = 0f;
            if (level > 1f) level = 1f;
            JSObject o = new JSObject();
            o.put("level", (double) level);
            notifyListeners("speechLevel", o);
        }

        @Override
        public void onPartialResults(Bundle partialResults) {
            ArrayList<String> heard = partialResults == null ? null
                    : partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            if (heard == null || heard.isEmpty() || heard.get(0) == null) return;
            lastPartial = heard.get(0);
            JSObject o = new JSObject();
            o.put("text", lastPartial);
            notifyListeners("speechPartial", o);
        }

        @Override
        public void onResults(Bundle results) {
            ArrayList<String> heard = results == null ? null
                    : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            String text = (heard != null && !heard.isEmpty() && heard.get(0) != null) ? heard.get(0) : lastPartial;
            finishListen(text, null);
        }

        @Override
        public void onError(int error) {
            if (cancelling) { finishListen("", null); return; }
            if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                // Nothing (more) was understood: keep what was heard before, if anything.
                finishListen(lastPartial, null);
            } else if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                finishListen(null, "permission_denied");
            } else if (error == SpeechRecognizer.ERROR_NETWORK || error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT
                    || error == SpeechRecognizer.ERROR_SERVER) {
                finishListen(null, "network");
            } else if (error == SpeechRecognizer.ERROR_AUDIO) {
                finishListen(null, "audio");
            } else if (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) {
                finishListen(null, "busy");
            } else if (error == SpeechRecognizer.ERROR_CLIENT) {
                finishListen(lastPartial, null);
            } else {
                finishListen(null, "speech_failed");
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        destroyRecognizer();
        listenCall = null;
    }

    /**
     * Fallback voice typing: opens the phone's own speech screen and returns one spoken phrase as text. Used when the
     * microphone permission is refused or the in-app recogniser is not available. Needs no permission.
     */
    @PluginMethod
    public void listenSystem(PluginCall call) {
        try {
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            intent.putExtra(RecognizerIntent.EXTRA_PROMPT, "Speak now");
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2500L);
            startActivityForResult(call, intent, "listenSystemResult");
        } catch (ActivityNotFoundException e) {
            call.reject("no_speech_service");
        } catch (Exception e) {
            call.reject("speech_failed");
        }
    }

    @ActivityCallback
    private void listenSystemResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        String text = "";
        if (result != null && result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            ArrayList<String> heard = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (heard != null && !heard.isEmpty() && heard.get(0) != null) text = heard.get(0);
        }
        JSObject out = new JSObject();
        out.put("text", text);
        call.resolve(out);
    }

    /** Opens this app's notification settings screen (falls back to the app's info screen). */
    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Context context = getContext();
        try {
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, context.getPackageName());
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            call.resolve();
        } catch (Exception first) {
            try {
                Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.fromParts("package", context.getPackageName(), null));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(intent);
                call.resolve();
            } catch (Exception second) {
                call.reject("Could not open the settings screen");
            }
        }
    }

    /** Is the app exempt from battery optimisation (phones that save battery aggressively stop alarms otherwise)? */
    @PluginMethod
    public void batteryStatus(PluginCall call) {
        try {
            Context context = getContext();
            boolean ignoring = true;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
                ignoring = pm != null && pm.isIgnoringBatteryOptimizations(context.getPackageName());
            }
            JSObject ret = new JSObject();
            ret.put("ignoring", ignoring);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not read the battery setting");
        }
    }

    /** Asks the phone to let the app run without battery limits (its own yes/no box), or opens the list of apps. */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Context context = getContext();
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:" + context.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            call.resolve();
        } catch (Exception first) {
            try {
                Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(intent);
                call.resolve();
            } catch (Exception second) {
                try {
                    Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.fromParts("package", context.getPackageName(), null));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(intent);
                    call.resolve();
                } catch (Exception third) {
                    call.reject("Could not open the battery settings");
                }
            }
        }
    }

    /** Asks the phone's home screen to place the Today widget (the person picks the spot). started=false when the launcher cannot do this. */
    @PluginMethod
    public void addWidget(PluginCall call) {
        try {
            Context context = getContext();
            AppWidgetManager manager = AppWidgetManager.getInstance(context);
            JSObject ret = new JSObject();
            boolean started = false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.isRequestPinAppWidgetSupported()) {
                started = manager.requestPinAppWidget(new ComponentName(context, TodayWidgetProvider.class), null, null);
            }
            ret.put("started", started);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not ask for the widget");
        }
    }

    /** Hands the widget the task list (a small JSON text) and redraws any widget on the home screen. */
    @PluginMethod
    public void setWidgetTasks(PluginCall call) {
        try {
            String tasks = call.getString("tasks", "[]");
            TodayWidgetService.storeTasks(getContext(), tasks == null ? "[]" : tasks);
            TodayWidgetProvider.refreshAll(getContext());
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not update the widget");
        }
    }

    /** Ticks and unticks made on the widget since the app last asked, as JSON text: [{"i":"taskId","x":1}]. */
    @PluginMethod
    public void takeWidgetToggles(PluginCall call) {
        try {
            JSObject ret = new JSObject();
            ret.put("toggles", TodayWidgetService.takeToggles(getContext()));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not read the widget changes");
        }
    }

    /** Opens a GitHub release download in the phone's browser, once. Only https GitHub release links are accepted. */
    @PluginMethod
    public void openUrl(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || !url.startsWith("https://github.com/") || !url.contains("/releases/download/")) {
            call.reject("Not a GitHub release link");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not open the download");
        }
    }

    /**
     * Update check without GitHub's API limit: reads where "releases/latest" redirects to (".../releases/tag/android-v123")
     * and returns the tag. Only https://github.com/ addresses are accepted.
     */
    @PluginMethod
    public void latestTag(final PluginCall call) {
        final String url = call.getString("url", "");
        if (url == null || !url.startsWith("https://github.com/") || !url.endsWith("/releases/latest")) {
            call.reject("Not a GitHub release address");
            return;
        }
        new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                try {
                    conn = (HttpURLConnection) new URL(url).openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(10000);
                    conn.setReadTimeout(10000);
                    conn.setRequestMethod("GET");
                    int code = conn.getResponseCode();
                    String location = conn.getHeaderField("Location");
                    if (code >= 300 && code < 400 && location != null) {
                        int at = location.lastIndexOf("/releases/tag/");
                        if (at >= 0) {
                            JSObject ret = new JSObject();
                            ret.put("tag", location.substring(at + "/releases/tag/".length()));
                            call.resolve(ret);
                            return;
                        }
                    }
                    call.reject("No release found (HTTP " + code + ")");
                } catch (Exception e) {
                    call.reject("Could not reach GitHub");
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        }).start();
    }

    /**
     * Saves a backup file into the Downloads folder (it stays there even if the app is uninstalled). Same name = replaced.
     * Old weekly files beyond the newest few are removed. Needs Android 10 or newer (the file is made through the
     * system's media store, which needs no storage permission).
     */
    @PluginMethod
    public void saveBackup(PluginCall call) {
        String name = call.getString("name", "");
        String text = call.getString("text", "");
        if (name == null || !name.matches("Cheqlist-backup-[0-9-]{10}\\.json") || text == null || text.length() == 0) {
            call.reject("Not a valid backup");
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.reject("Saving files needs Android 10 or newer");
            return;
        }
        try {
            ContentResolver resolver = getContext().getContentResolver();
            Uri collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
            try {
                resolver.delete(collection, MediaStore.MediaColumns.DISPLAY_NAME + "=?", new String[] { name });
            } catch (Exception ignored) {
                // another app's file with that name stays; the new one gets a number added by the phone
            }
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            values.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri uri = resolver.insert(collection, values);
            if (uri == null) {
                call.reject("The phone did not allow creating the file");
                return;
            }
            OutputStream out = resolver.openOutputStream(uri);
            if (out == null) {
                call.reject("Could not open the file for writing");
                return;
            }
            try {
                out.write(text.getBytes(StandardCharsets.UTF_8));
            } finally {
                out.close();
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, done, null, null);
            pruneBackups(resolver, collection);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not save the backup file");
        }
    }

    private void pruneBackups(ContentResolver resolver, Uri collection) {
        Cursor cursor = null;
        try {
            cursor = resolver.query(collection,
                    new String[] { MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME },
                    MediaStore.MediaColumns.DISPLAY_NAME + " LIKE ?", new String[] { BACKUP_PREFIX + "%" },
                    MediaStore.MediaColumns.DISPLAY_NAME + " DESC");
            if (cursor == null) return;
            List<Long> old = new ArrayList<Long>();
            int index = 0;
            while (cursor.moveToNext()) {
                if (++index > BACKUPS_KEPT) old.add(cursor.getLong(0));
            }
            for (Long id : old) {
                try {
                    resolver.delete(ContentUris.withAppendedId(collection, id), null, null);
                } catch (Exception ignored) {
                    // not ours to delete: leave it
                }
            }
        } catch (Exception ignored) {
            // pruning is a courtesy
        } finally {
            if (cursor != null) cursor.close();
        }
    }
}
