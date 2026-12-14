'use client';
import { useState } from 'react';
import Link from 'next/link';
import { api } from './api';
import { authSecret, createIdentity, openIdentity } from './crypto.js';
import { saveKey } from './keystore.js';
import { safeNext } from './format';
import { ChatIcon, BoltIcon, UsersIcon, ClipIcon, LockIcon } from './icons';

const FEATURES = [
  [BoltIcon, 'Messages arrive instantly', 'No refreshing: new messages, typing and read ticks appear live.'],
  [UsersIcon, 'One-to-one and groups', 'Talk to one person or bring the whole team together.'],
  [ClipIcon, 'Share photos and files', 'Send photos, videos, voice messages and documents up to 25 MB.'],
  [LockIcon, 'End-to-end encrypted', 'Only the people in a chat can read it. Not even the server can.'],
];

export default function AuthForm({ mode, next }) {
  const register = mode === 'register';
  const [form, setForm] = useState({ firstName: '', lastName: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  // The server only ever gets a secret derived from the password; the password itself also seals the
  // private key, which is kept on this device so messages can be read.
  async function submit(e) {
    e.preventDefault();
    if (!form.email.trim() || !form.password) return setError('Enter your email and password.');
    // The server cannot see the password any more, so its length is checked here.
    if (register && form.password.length < 8) return setError('Use at least 8 characters for your password.');
    setError('');
    setBusy('Securing your account…');
    try {
      const password = await authSecret(form.email, form.password);
      if (register) {
        const { privateKey, bundle } = await createIdentity(form.password);
        const { user } = await api('/api/auth/register', { method: 'POST', body: { ...form, password, keys: bundle } });
        await saveKey(user.id, privateKey).catch(() => {});
      } else {
        const { user, keys } = await api('/api/auth/login', { method: 'POST', body: { email: form.email, password } });
        setBusy('Unlocking your messages…');
        await saveKey(user.id, await unlockedKey(keys)).catch(() => {});
      }
      window.location.href = safeNext(next);
    } catch (err) {
      setError(err.message);
      setBusy('');
    }
  }

  // An account made before encryption gets its key pair on its first sign-in.
  async function unlockedKey(keys) {
    if (keys) return openIdentity(form.password, keys);
    const { privateKey, bundle } = await createIdentity(form.password);
    await api('/api/me/keys', { method: 'PUT', body: { keys: bundle } });
    return privateKey;
  }

  const nextQuery = safeNext(next) === next ? `?next=${encodeURIComponent(next)}` : '';

  return (
    <div className="auth">
      <section className="auth-brand">
        <div className="brand">
          <span className="brand-mark"><ChatIcon size={22} /></span>
          <span>Chat</span>
        </div>
        <h1>Conversations that keep up with you.</h1>
        <ul className="features">
          {FEATURES.map(([Icon, title, text]) => (
            <li key={title}>
              <span className="feature-icon"><Icon size={18} /></span>
              <span>
                <strong>{title}</strong>
                <span>{text}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="auth-panel">
        <form className="auth-card" onSubmit={submit} noValidate>
          <div className="brand brand-small">
            <span className="brand-mark"><ChatIcon size={20} /></span>
            <span>Chat</span>
          </div>
          <h2>{register ? 'Create your account' : 'Welcome back'}</h2>
          <p className="muted">{register ? 'It takes less than a minute.' : 'Sign in to continue your conversations.'}</p>

          {register && (
            <div className="field-row">
              <label className="field">
                <span>First name</span>
                <input value={form.firstName} onChange={set('firstName')} autoComplete="given-name" required maxLength={50} />
              </label>
              <label className="field">
                <span>Last name</span>
                <input value={form.lastName} onChange={set('lastName')} autoComplete="family-name" required maxLength={50} />
              </label>
            </div>
          )}
          <label className="field">
            <span>Email</span>
            <input type="email" value={form.email} onChange={set('email')} autoComplete="email" required />
          </label>
          <label className="field">
            <span>Password</span>
            <input
              type="password"
              value={form.password}
              onChange={set('password')}
              autoComplete={register ? 'new-password' : 'current-password'}
              required
              minLength={register ? 8 : undefined}
            />
            {register && <small className="muted">At least 8 characters.</small>}
          </label>

          {error && <p className="form-error" role="alert">{error}</p>}

          <button className="btn primary block" disabled={!!busy}>
            {busy || (register ? 'Create account' : 'Sign in')}
          </button>
          <p className="switch">
            {register ? 'Already have an account? ' : 'New here? '}
            <Link href={`${register ? '/login' : '/register'}${nextQuery}`}>{register ? 'Sign in' : 'Create an account'}</Link>
          </p>
        </form>
      </section>
    </div>
  );
}
