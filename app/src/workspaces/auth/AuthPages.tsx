import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api, errorMessage } from '@/lib/api';
import { qk, useMe } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ErrorBox, Field } from '@/components/common/common';
import { withBase } from '@/lib/base';

function Frame({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-xl border border-border bg-panel p-6 shadow-xl">
        <div className="mb-5 flex items-center gap-2">
          <img src={withBase('/favicon.svg')} alt="" className="size-7" />
          <span className="font-semibold">HomeNet Planner</span>
        </div>
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="mb-5 text-sm text-muted">{subtitle}</p>
        {children}
      </div>
    </div>
  );
}

function useAuthSubmit(path: string) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent, body: object) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await api.post(path, body);
      await qc.invalidateQueries({ queryKey: qk.me });
      void navigate({ to: '/' });
    } catch (x) {
      setErr(errorMessage(x));
    } finally {
      setBusy(false);
    }
  };
  return { err, busy, submit };
}

export function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const { err, busy, submit } = useAuthSubmit('/auth/login');
  return (
    <Frame title="Sign in" subtitle="Local account on this server.">
      <form className="space-y-3" onSubmit={(e) => void submit(e, { username, password })}>
        <Field label="Username" htmlFor="login-user">
          <Input
            id="login-user"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoFocus
          />
        </Field>
        <Field label="Password" htmlFor="login-pass">
          <Input
            id="login-pass"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        {err ? <ErrorBox error={err} /> : null}
        <Button type="submit" className="w-full" disabled={busy || !username || !password}>
          Sign in
        </Button>
      </form>
    </Frame>
  );
}

export function SetupPage() {
  const me = useMe();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const { err, busy, submit } = useAuthSubmit('/auth/setup');
  const mismatch = confirm.length > 0 && confirm !== password;
  if (me.data && !me.data.needsSetup) {
    return (
      <Frame title="Already set up" subtitle="An owner account exists.">
        <a className="text-accent" href={withBase('/login')}>
          Go to sign in
        </a>
      </Frame>
    );
  }
  return (
    <Frame title="Create the owner account" subtitle="First run. This account can manage users and settings.">
      <form className="space-y-3" onSubmit={(e) => void submit(e, { username, password })}>
        <Field label="Username" htmlFor="setup-user">
          <Input
            id="setup-user"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </Field>
        <Field
          label="Password"
          htmlFor="setup-pass"
          hint="At least 10 characters. Stored as an argon2id hash."
        >
          <Input
            id="setup-pass"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus
          />
        </Field>
        <Field label="Confirm password" htmlFor="setup-confirm">
          <Input
            id="setup-confirm"
            type="password"
            autoComplete="new-password"
            value={confirm}
            aria-invalid={mismatch}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </Field>
        {err ? <ErrorBox error={err} /> : null}
        <Button
          type="submit"
          className="w-full"
          disabled={busy || password.length < 10 || password !== confirm}
        >
          Create owner
        </Button>
      </form>
    </Frame>
  );
}
