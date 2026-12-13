import type { CapacitorConfig } from '@capacitor/cli';

// Android shell for private use. The web build already uses a relative base (vite.config.ts), which
// is what the WebView needs, so the shell ships `dist/` unchanged: `npm run android:apk`.
// Not in tsconfig's `include`; the Capacitor CLI reads it directly.
const config: CapacitorConfig = {
  appId: 'com.danman113.recapreader',
  appName: 'Recap Reader',
  webDir: 'dist',
  // Paper colour of the default (sepia) theme; MainActivity switches to the saved theme's.
  backgroundColor: '#f4ecd8',
  android: {
    backgroundColor: '#f4ecd8',
  },
};

export default config;
