// Web app manifest (served at /manifest.webmanifest): lets phones and desktops install the app.
export default function manifest() {
  return {
    name: 'Chat',
    short_name: 'Chat',
    description: 'Private, end-to-end encrypted chat.',
    id: '/chat',
    start_url: '/chat',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#f3f4f9',
    theme_color: '#5b5bf0',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  };
}
