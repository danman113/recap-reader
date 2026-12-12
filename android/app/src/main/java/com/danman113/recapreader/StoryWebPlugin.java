package com.danman113.recapreader;

import android.annotation.SuppressLint;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.ScriptHandler;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;

import java.util.LinkedHashSet;
import java.util.Set;

/**
 * A second, real browser view drawn over the reader, for a story site (fanfiction.net).
 *
 * The reader can't read that site's pages: it is another origin, and Cloudflare only serves pages to a
 * real browser that passes its check. This view is that browser. The person browses in it and solves any
 * Cloudflare check themselves; the reader then runs scripts inside it, so every request comes from the
 * view with the cookies it earned. Nothing copies cookies to another client.
 *
 * The view can also be kept loaded but hidden, for background work. When that work hits a check, the
 * reader shows the view again (with a banner) so the person can solve it.
 *
 * Pages talk back through `window.recapBridge.postMessage(string)`, which exists only on the allowed
 * origins (androidx.webkit's origin-scoped message listener), and only main-frame messages are passed on.
 * Their content is untrusted: the reader sanitizes it.
 *
 * Events to JS: pageStarted {url}, pageLoaded {url, title}, loadError {url, description},
 * message {data, origin}, action {}, closed {}.
 */
@CapacitorPlugin(name = "StoryWeb")
public class StoryWebPlugin extends Plugin {
    /** Pages that may stay in the view besides the allowed origins: Cloudflare's check and its widget. */
    private static final String[] CHALLENGE_HOST_SUFFIXES = { "cloudflare.com" };

    private FrameLayout container;
    private WebView web;
    private TextView titleView;
    private TextView banner;
    private Button actionButton;
    private OnBackPressedCallback backCallback;
    private Set<String> origins = new LinkedHashSet<>();
    private ScriptHandler injected;
    /** The reader's status/navigation bar icon style, restored when the view hides. */
    private Boolean readerLightBars;

    // ------------------------------------------------------------------ methods

    /** Creates the view if needed and loads `url`. Options: url, origins (string[]), visible (default true). */
    @PluginMethod
    public void open(PluginCall call) {
        String url = call.getString("url");
        Set<String> wanted = new LinkedHashSet<>();
        JSArray list = call.getArray("origins");
        try {
            if (list != null) for (Object o : list.toList()) wanted.add(String.valueOf(o));
        } catch (JSONException e) {
            call.reject("origins must be an array of strings");
            return;
        }
        if (url == null || wanted.isEmpty()) {
            call.reject("url and origins are required");
            return;
        }
        if (!wanted.contains(originOf(url))) {
            call.reject("url is not on an allowed origin");
            return;
        }
        boolean visible = Boolean.TRUE.equals(call.getBoolean("visible", true));
        getActivity().runOnUiThread(() -> {
            if (web != null && !wanted.equals(origins)) teardown();
            if (web == null) build(wanted);
            setVisible(visible);
            web.loadUrl(url);
            call.resolve();
        });
    }

    @PluginMethod
    public void show(PluginCall call) {
        onUi(call, () -> setVisible(true));
    }

    @PluginMethod
    public void hide(PluginCall call) {
        onUi(call, () -> setVisible(false));
    }

    /** Hides and destroys the view. Cookies survive (they belong to the app's cookie store). */
    @PluginMethod
    public void destroy(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            teardown();
            call.resolve();
        });
    }

    /** Navigates the open view. The url must be on an allowed origin. */
    @PluginMethod
    public void load(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !origins.contains(originOf(url))) {
            call.reject("url is not on an allowed origin");
            return;
        }
        onUi(call, () -> web.loadUrl(url));
    }

    /**
     * Runs `script` in the page and resolves {result} with its JSON-encoded value. Promises are not
     * awaited: long-running work should report through recapBridge.postMessage instead.
     */
    @PluginMethod
    public void evaluate(PluginCall call) {
        String script = call.getString("script");
        if (script == null) {
            call.reject("script is required");
            return;
        }
        getActivity().runOnUiThread(() -> {
            if (web == null) {
                call.reject("not open");
                return;
            }
            if (!origins.contains(originOf(web.getUrl()))) {
                call.reject("the page is not on an allowed origin");
                return;
            }
            web.evaluateJavascript(script, (result) -> {
                JSObject ret = new JSObject();
                ret.put("result", result);
                call.resolve(ret);
            });
        });
    }

    /**
     * Runs `script` at the start of every allowed-origin page (main frame) from now on, replacing the
     * previous one. Pass no script to remove it. Rejects where the WebView is too old to support it.
     */
    @PluginMethod
    public void setScript(PluginCall call) {
        String script = call.getString("script");
        getActivity().runOnUiThread(() -> {
            if (web == null) {
                call.reject("not open");
                return;
            }
            if (injected != null) {
                injected.remove();
                injected = null;
            }
            if (script != null) {
                if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                    call.reject("This WebView cannot inject scripts; update Android System WebView");
                    return;
                }
                injected = WebViewCompat.addDocumentStartJavaScript(web, script, origins);
            }
            call.resolve();
        });
    }

    /** Shows the top bar's action button with `label`, or hides it when there is no label. */
    @PluginMethod
    public void setAction(PluginCall call) {
        String label = call.getString("label");
        onUi(call, () -> {
            actionButton.setText(label == null ? "" : label);
            actionButton.setVisibility(label == null ? View.GONE : View.VISIBLE);
        });
    }

    /** Shows a message strip under the top bar, or hides it when there is no text. */
    @PluginMethod
    public void setBanner(PluginCall call) {
        String text = call.getString("text");
        onUi(call, () -> {
            banner.setText(text == null ? "" : text);
            banner.setVisibility(text == null ? View.GONE : View.VISIBLE);
        });
    }

    /** Copies `text` to the clipboard (diagnostics the person can paste elsewhere). */
    @PluginMethod
    public void copy(PluginCall call) {
        String text = call.getString("text", "");
        getActivity().runOnUiThread(() -> {
            ClipboardManager cm = (ClipboardManager) getActivity().getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("Recap Reader", text));
            call.resolve();
        });
    }

    // ------------------------------------------------------------------ view

    @SuppressLint("SetJavaScriptEnabled")
    private void build(Set<String> allowed) {
        origins = allowed;
        android.app.Activity activity = getActivity();

        container = new FrameLayout(activity);
        // Shows behind the status and navigation bars (the insets below), so it matches the top bar.
        container.setBackgroundColor(Color.parseColor("#f7f3ea"));
        container.setVisibility(View.GONE);
        // Edge-to-edge is on (target SDK 36): keep the bar and page clear of the status and navigation bars.
        ViewCompat.setOnApplyWindowInsetsListener(container, (v, insets) -> {
            Insets i = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            v.setPadding(i.left, i.top, i.right, i.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        LinearLayout column = new LinearLayout(activity);
        column.setOrientation(LinearLayout.VERTICAL);
        container.addView(column, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        LinearLayout bar = new LinearLayout(activity);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(Color.parseColor("#f7f3ea"));
        bar.setPadding(dp(4), 0, dp(4), 0);
        column.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)));

        Button close = flatButton("Close");
        close.setOnClickListener((v) -> closeByUser());
        bar.addView(close);

        titleView = new TextView(activity);
        titleView.setSingleLine(true);
        titleView.setEllipsize(android.text.TextUtils.TruncateAt.END);
        titleView.setTextColor(Color.parseColor("#3b342b"));
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        titleView.setPadding(dp(8), 0, dp(8), 0);
        bar.addView(titleView, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        actionButton = flatButton("");
        actionButton.setTypeface(Typeface.DEFAULT_BOLD);
        actionButton.setVisibility(View.GONE);
        actionButton.setOnClickListener((v) -> notifyListeners("action", new JSObject()));
        bar.addView(actionButton);

        banner = new TextView(activity);
        banner.setBackgroundColor(Color.parseColor("#fff1c2"));
        banner.setTextColor(Color.parseColor("#3b342b"));
        banner.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        banner.setPadding(dp(12), dp(8), dp(12), dp(8));
        banner.setVisibility(View.GONE);
        column.addView(banner, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        web = new WebView(activity);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setSupportMultipleWindows(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        CookieManager.getInstance().setAcceptCookie(true);
        // Cloudflare's check runs in a challenges.cloudflare.com frame inside the site's page.
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onReceivedTitle(WebView view, String title) {
                titleView.setText(title);
            }
        });
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "recapBridge", origins, (view, message, sourceOrigin, isMainFrame, reply) -> {
                if (!isMainFrame || message.getData() == null) return;
                JSObject ev = new JSObject();
                ev.put("data", message.getData());
                ev.put("origin", sourceOrigin.toString());
                notifyListeners("message", ev);
            });
        }
        column.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        ViewGroup root = activity.findViewById(android.R.id.content);
        root.addView(container, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        ViewCompat.requestApplyInsets(container);

        // Registered after Capacitor's own back handling, so it wins while the view is visible.
        backCallback = new OnBackPressedCallback(false) {
            @Override
            public void handleOnBackPressed() {
                if (web != null && web.canGoBack()) web.goBack();
                else closeByUser();
            }
        };
        getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), backCallback);
    }

    private void setVisible(boolean visible) {
        if (container == null) return;
        // INVISIBLE, not GONE: a hidden page keeps its full-screen layout while background work runs.
        boolean was = container.getVisibility() == View.VISIBLE;
        container.setVisibility(visible ? View.VISIBLE : View.INVISIBLE);
        backCallback.setEnabled(visible);
        if (visible) container.bringToFront();
        if (visible != was) lightBars(visible);
    }

    /** Dark icons over the view's light bars while it shows; the reader's own style again after. */
    private void lightBars(boolean viewShowing) {
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(getActivity().getWindow(), getActivity().getWindow().getDecorView());
        if (viewShowing) {
            readerLightBars = c.isAppearanceLightStatusBars();
            c.setAppearanceLightStatusBars(true);
            c.setAppearanceLightNavigationBars(true);
        } else if (readerLightBars != null) {
            c.setAppearanceLightStatusBars(readerLightBars);
            c.setAppearanceLightNavigationBars(readerLightBars);
            readerLightBars = null;
        }
    }

    private void closeByUser() {
        setVisible(false);
        notifyListeners("closed", new JSObject());
    }

    private void teardown() {
        if (web == null) return;
        setVisible(false);
        if (backCallback != null) backCallback.remove();
        backCallback = null;
        injected = null;
        ((ViewGroup) container.getParent()).removeView(container);
        web.stopLoading();
        web.destroy();
        web = null;
        container = null;
    }

    @Override
    protected void handleOnDestroy() {
        teardown();
    }

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            String scheme = uri.getScheme();
            if (!"https".equals(scheme) && !"http".equals(scheme)) return true;
            if (origins.contains(originOf(uri.toString())) || isChallengeHost(uri.getHost())) return false;
            // Anything else (another site) opens in the person's browser, not in this view.
            try {
                getActivity().startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (ActivityNotFoundException ignored) {
                // No browser installed: stay put.
            }
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            JSObject ev = new JSObject();
            ev.put("url", url);
            notifyListeners("pageStarted", ev);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            JSObject ev = new JSObject();
            ev.put("url", url);
            ev.put("title", view.getTitle());
            notifyListeners("pageLoaded", ev);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            JSObject ev = new JSObject();
            ev.put("url", request.getUrl().toString());
            ev.put("description", String.valueOf(error.getDescription()));
            notifyListeners("loadError", ev);
        }
    }

    // ------------------------------------------------------------------ helpers

    private void onUi(PluginCall call, Runnable r) {
        getActivity().runOnUiThread(() -> {
            if (web == null) {
                call.reject("not open");
                return;
            }
            r.run();
            call.resolve();
        });
    }

    private static boolean isChallengeHost(String host) {
        if (host == null) return false;
        for (String suffix : CHALLENGE_HOST_SUFFIXES) {
            if (host.equals(suffix) || host.endsWith("." + suffix)) return true;
        }
        return false;
    }

    /** "https://www.example.com" for any URL on it, with the port only when it isn't the default. */
    static String originOf(String url) {
        if (url == null) return "";
        Uri u = Uri.parse(url);
        if (u.getScheme() == null || u.getHost() == null) return "";
        int port = u.getPort();
        boolean defaultPort = port == -1 || ("https".equals(u.getScheme()) && port == 443) || ("http".equals(u.getScheme()) && port == 80);
        return u.getScheme() + "://" + u.getHost() + (defaultPort ? "" : ":" + port);
    }

    private Button flatButton(String label) {
        Button b = new Button(getActivity(), null, android.R.attr.borderlessButtonStyle);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextColor(Color.parseColor("#7a4a1e"));
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        return b;
    }

    private int dp(int v) {
        return Math.round(v * getActivity().getResources().getDisplayMetrics().density);
    }
}
