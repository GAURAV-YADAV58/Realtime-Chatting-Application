import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="center-page">
      <h1>Page not found</h1>
      <p className="muted">The page you opened does not exist.</p>
      <Link className="btn primary" href="/">Go to your chats</Link>
    </div>
  );
}
