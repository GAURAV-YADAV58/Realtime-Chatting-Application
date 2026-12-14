import './globals.css';
import '../styles/sidebar.css';
import '../styles/chat.css';
import '../styles/dialogs.css';
import '../styles/calls.css'; // calls: call screens, call bar, call log (components/calls)
import { THEME_BG } from '../components/prefs';

export const metadata = {
  title: 'Chat',
  description: 'Private, end-to-end encrypted chat: one-to-one and groups, photos, files, voice notes and status.',
  applicationName: 'Chat',
  appleWebApp: { capable: true, title: 'Chat', statusBarStyle: 'default' },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  // No themeColor here: the boot script below writes the theme-color tags from the chosen theme (applyThemeColor in
  // components/prefs.js keeps them in step), and React-rendered tags changed before hydration would not match.
};

// Runs before the first paint: puts the saved theme, accent, wallpaper and text size on <html> so the page never
// flashes in the wrong colours. Same attributes as applyPrefs() in components/prefs.js, and the same theme-color
// tags as applyThemeColor() there.
const BOOT = `(function(){try{var p=JSON.parse(localStorage.getItem('chat-prefs')||'{}')||{};var d=document.documentElement.dataset;d.theme=p.theme||'system';d.accent=p.accent||'indigo';d.wallpaper=p.wallpaper||'dots';d.font=p.fontSize||'medium';var c=${JSON.stringify(THEME_BG)};['light','dark'].forEach(function(s){var q='(prefers-color-scheme: '+s+')';var m=document.querySelector('meta[name="theme-color"][media="'+q+'"]');if(!m){m=document.createElement('meta');m.name='theme-color';m.media=q;document.head.appendChild(m);}m.content=c[d.theme==='system'?s:d.theme]||c[s];});}catch(e){}})();`;

export default function RootLayout({ children }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BOOT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
