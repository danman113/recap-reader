package com.danman113.recapreader;

import android.graphics.drawable.ColorDrawable;
import android.os.Bundle;

import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugins must be registered before the bridge starts.
        registerPlugin(StoryWebPlugin.class);
        registerPlugin(AppShellPlugin.class);
        super.onCreate(savedInstanceState);
        // Between the splash screen and the reader's first frame, show the reader's own paper colour
        // rather than the theme's default white or black.
        int paper = AppShellPlugin.savedPaper(this, ContextCompat.getColor(this, R.color.launch_paper));
        getWindow().setBackgroundDrawable(new ColorDrawable(paper));
        if (bridge != null && bridge.getWebView() != null) bridge.getWebView().setBackgroundColor(paper);
    }
}
