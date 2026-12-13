package com.danman113.recapreader;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The app's own glue with Android:
 *
 * - The reader's paper colour, remembered so the next launch starts in it (MainActivity) instead of
 *   flashing a light screen before a dark theme.
 * - Files and links other apps hand to the app: "Open with" on a book file, Share on a file or on a
 *   story link, or a tapped fanfiction.net / AO3 link. Files are copied into the app's cache (a content://
 *   grant ends with the activity) and queued; the reader takes the queue when it is ready, and an
 *   `incoming` event tells it more arrived while it runs.
 *
 * Queue items: {kind: "file", path, name, type} | {kind: "text", text} | {kind: "error", message}.
 */
@CapacitorPlugin(name = "Shell")
public class AppShellPlugin extends Plugin {
    private static final String PREFS = "recap.shell";
    private static final String INCOMING_DIR = "incoming";
    /** Larger files are refused rather than copied (no book comes close). */
    private static final long MAX_BYTES = 300L * 1024 * 1024;

    private final List<JSObject> queue = new ArrayList<>();
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    /** The paper colour saved by setPaper, or `fallback` before the reader has saved one. */
    static int savedPaper(Context context, int fallback) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getInt("paper", fallback);
    }

    @Override
    public void load() {
        // Copies left over from an earlier run. The launch intent is handled after this (handleOnNewIntent).
        File[] old = incomingDir().listFiles();
        if (old != null) for (File f : old) f.delete();
    }

    // ------------------------------------------------------------------ paper

    /** Options: theme (reader theme id), color ("#rrggbb", its paper). */
    @PluginMethod
    public void setPaper(PluginCall call) {
        String theme = call.getString("theme", "");
        int color;
        try {
            color = Color.parseColor(call.getString("color", ""));
        } catch (IllegalArgumentException e) {
            call.reject("color must be #rrggbb");
            return;
        }
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        prefs.edit().putInt("paper", color).putString("theme", theme).apply();
        // Android 13+ lets the app choose the theme of its next splash screen; older versions follow the
        // system's dark mode (values-night/paper.xml).
        int style = launchStyle(theme);
        if (style != 0 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getActivity().runOnUiThread(() -> {
                try {
                    getActivity().getSplashScreen().setSplashScreenTheme(style);
                } catch (RuntimeException e) {
                    Logger.warn("Recap", "Could not set the splash screen theme: " + e.getMessage());
                }
            });
        }
        call.resolve();
    }

    private static int launchStyle(String theme) {
        switch (theme) {
            case "light": return R.style.Launch_Light;
            case "sepia": return R.style.Launch_Sepia;
            case "gray": return R.style.Launch_Gray;
            case "dark": return R.style.Launch_Dark;
            case "black": return R.style.Launch_Black;
            default: return 0;
        }
    }

    // ------------------------------------------------------------------ incoming files and links

    /** Returns the queued items ({items: [...]}) and empties the queue. */
    @PluginMethod
    public void takeIncoming(PluginCall call) {
        JSArray items = new JSArray();
        synchronized (queue) {
            for (JSObject o : queue) items.put(o);
            queue.clear();
        }
        JSObject ret = new JSObject();
        ret.put("items", items);
        call.resolve(ret);
    }

    /** Deletes a copied file once the reader has read it. Options: path (as the queue gave it). */
    @PluginMethod
    public void discard(PluginCall call) {
        String path = call.getString("path");
        if (path != null) {
            File f = new File(path);
            File dir = f.getParentFile();
            if (dir != null && dir.equals(incomingDir())) f.delete();
        }
        call.resolve();
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        // Reopened from Recents: Android hands back the intent that first started the app, already handled.
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        String type = intent.getType();
        switch (intent.getAction()) {
            case Intent.ACTION_VIEW: {
                Uri uri = intent.getData();
                if (uri == null) return;
                String scheme = uri.getScheme();
                if ("https".equals(scheme) || "http".equals(scheme)) enqueueText(uri.toString());
                else if (ContentResolver.SCHEME_CONTENT.equals(scheme)) enqueueFile(uri, type);
                break;
            }
            case Intent.ACTION_SEND: {
                Uri stream = streamExtra(intent);
                if (stream != null) {
                    enqueueFile(stream, type);
                } else {
                    CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
                    if (text != null) enqueueText(text.toString());
                }
                break;
            }
            case Intent.ACTION_SEND_MULTIPLE: {
                ArrayList<Uri> streams = streamsExtra(intent);
                if (streams != null) for (Uri u : streams) enqueueFile(u, null);
                break;
            }
            default:
                return;
        }
        // Handled: an activity recreated later must not see it again.
        getActivity().setIntent(new Intent(Intent.ACTION_MAIN));
    }

    @SuppressWarnings("deprecation")
    private static Uri streamExtra(Intent intent) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class)
            : intent.getParcelableExtra(Intent.EXTRA_STREAM);
    }

    @SuppressWarnings("deprecation")
    private static ArrayList<Uri> streamsExtra(Intent intent) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class)
            : intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
    }

    private void enqueueText(String text) {
        JSObject o = new JSObject();
        o.put("kind", "text");
        o.put("text", text);
        enqueue(o);
    }

    /** Copies the file in the background (it can be large), then queues it. */
    private void enqueueFile(Uri uri, String intentType) {
        ContentResolver resolver = getContext().getContentResolver();
        io.execute(() -> {
            String type = resolver.getType(uri);
            if (type == null) type = intentType != null ? intentType : "";
            String name = withExtension(sanitize(displayName(resolver, uri)), type);
            File dir = incomingDir();
            dir.mkdirs();
            File out = new File(dir, System.nanoTime() + "-" + name);
            JSObject o = new JSObject();
            try (InputStream in = resolver.openInputStream(uri); OutputStream os = new FileOutputStream(out)) {
                if (in == null) throw new IOException("the other app sent nothing");
                byte[] buf = new byte[64 * 1024];
                long total = 0;
                for (int n; (n = in.read(buf)) > 0; ) {
                    total += n;
                    if (total > MAX_BYTES) throw new IOException("the file is larger than 300 MB");
                    os.write(buf, 0, n);
                }
                o.put("kind", "file");
                o.put("path", out.getAbsolutePath());
                o.put("name", name);
                o.put("type", type);
            } catch (IOException | SecurityException e) {
                out.delete();
                o.put("kind", "error");
                o.put("message", "Could not open " + name + ": " + e.getMessage());
            }
            enqueue(o);
        });
    }

    private void enqueue(JSObject item) {
        synchronized (queue) {
            queue.add(item);
        }
        // Replies to the WebView go out on the main thread.
        getBridge().executeOnMainThread(() -> notifyListeners("incoming", new JSObject()));
    }

    private File incomingDir() {
        return new File(getContext().getCacheDir(), INCOMING_DIR);
    }

    private static String displayName(ContentResolver resolver, Uri uri) {
        try (Cursor c = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getString(0);
        } catch (RuntimeException ignored) {
            // Some providers refuse the query; fall back to the URI.
        }
        String last = uri.getLastPathSegment();
        return last != null ? last : "book";
    }

    private static String sanitize(String name) {
        String s = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        if (s.isEmpty() || s.startsWith(".")) s = "book" + s;
        return s.length() > 120 ? s.substring(s.length() - 120) : s;
    }

    /** The reader picks the format by extension, so a name without one gets it from the type. */
    private static String withExtension(String name, String type) {
        String lower = name.toLowerCase();
        for (String ext : new String[] { ".epub", ".html", ".htm", ".xhtml", ".txt", ".json" }) {
            if (lower.endsWith(ext)) return name;
        }
        switch (type) {
            case "application/epub+zip": return name + ".epub";
            case "text/html": return name + ".html";
            case "application/xhtml+xml": return name + ".xhtml";
            default: return name + ".txt";
        }
    }
}
