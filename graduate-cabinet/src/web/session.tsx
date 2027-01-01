import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ApiFailure, get, messageOf, post } from './api.ts';
import { Alert, onSubmit, text, useAction } from './ui.tsx';

export interface Me { role: 'owner' | 'issuer' | 'operator'; fullName: string }

/** Показує вхід або вміст для користувача, що ввійшов. */
export function Session({ identifierLabel, children }: { identifierLabel: string; children: (me: Me) => ReactNode }) {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [error, setError] = useState('');
  const load = useCallback(() => void get<Me>('/me').then(setMe, (e) => {
    if (e instanceof ApiFailure && e.code === 'unauthenticated') setMe(null);
    else setError(messageOf(e));
  }), []);
  useEffect(load, [load]);

  if (error) return <Alert>{error}</Alert>;
  if (me === undefined) return <p role="status">Завантажуємо…</p>;
  if (me === null) return <Login label={identifierLabel} onDone={load} />;
  return (
    <>
      <div className="row">
        <p>Ви ввійшли як <strong>{me.fullName}</strong></p>
        <button className="secondary" onClick={() => void post('/auth/logout').then(() => setMe(null), (e) => setError(messageOf(e)))}>Вийти</button>
      </div>
      {children(me)}
    </>
  );
}

function Login({ label, onDone }: { label: string; onDone: () => void }) {
  const [challengeId, setChallengeId] = useState('');
  const { busy, error, run } = useAction();
  return challengeId ? (
    <form key="code" className="panel" onSubmit={onSubmit((f) => void run(async () => {
      await post('/auth/verify-code', { challengeId, code: text(f, 'code') });
      onDone();
    }))}>
      <p role="status">Якщо дані є в системі, код надіслано на зареєстровану пошту. Він діє 10 хвилин.</p>
      <label htmlFor="code">Код із листа</label>
      <input id="code" name="code" required inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} title="6 цифр" autoFocus />
      <Alert>{error}</Alert>
      <div className="row">
        <button disabled={busy}>Увійти</button>
        <button type="button" className="secondary" onClick={() => setChallengeId('')}>Надіслати новий код</button>
      </div>
    </form>
  ) : (
    <form key="identifier" className="panel" onSubmit={onSubmit((f) => void run(async () => {
      setChallengeId((await post<{ challengeId: string }>('/auth/request-code', { identifier: text(f, 'identifier') })).challengeId);
    }))}>
      <label htmlFor="identifier">{label}</label>
      <input id="identifier" name="identifier" required minLength={3} maxLength={254} autoComplete="username" />
      <p className="hint">Одноразовий код надійде на зареєстровану пошту.</p>
      <Alert>{error}</Alert>
      <button disabled={busy}>Отримати код</button>
    </form>
  );
}
