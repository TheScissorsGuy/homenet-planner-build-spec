import { useState } from 'react';
import { Plus, Users } from 'lucide-react';
import { ROLES } from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useApiMutation, useUsers } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, PageHeader } from '@/components/common/common';
import { ShareLinksPanel } from './ShareLinksPanel';

export default function UsersPage() {
  const app = useApp();
  const isOwner = app.can('owner') && !app.authDisabled;
  const users = useUsers(isOwner);
  const [f, setF] = useState({ username: '', password: '', role: 'viewer' });
  const [err, setErr] = useState<string | null>(null);
  const call = useApiMutation((fn: () => Promise<unknown>) => fn(), [['users']]);
  const run = (fn: () => Promise<unknown>) => {
    setErr(null);
    call.mutateAsync(fn).catch((e) => setErr(errorMessage(e)));
  };

  return (
    <div>
      <PageHeader
        title="Users & Sharing"
        icon={Users}
        description="Local accounts with Owner, Editor or Viewer roles, and read-only share links."
      />
      {app.authDisabled ? (
        <EmptyState title="Login is disabled">
          The server runs with <code className="font-mono">AUTH_DISABLED=true</code> (e.g. behind an
          authenticating reverse proxy), so everyone is treated as the owner.
        </EmptyState>
      ) : !isOwner ? (
        <EmptyState title="Owners only">Ask an owner to manage users.</EmptyState>
      ) : (
        <>
          {err ? (
            <div className="mb-3">
              <ErrorBox error={err} />
            </div>
          ) : null}
          <Card className="mb-4">
            <CardHeader title="Accounts" />
            <Table>
              <thead>
                <tr>
                  <Th>Username</Th>
                  <Th>Role</Th>
                  <Th>Status</Th>
                  <Th />
                </tr>
              </thead>
              <tbody>
                {users.data?.map((u) => (
                  <tr key={u.id}>
                    <Td className="font-medium">
                      {u.username}
                      {u.id === app.user?.id ? <span className="ml-2 text-xs text-muted">(you)</span> : null}
                    </Td>
                    <Td>
                      <Select
                        className="h-8 w-auto"
                        value={u.role}
                        aria-label={`Role for ${u.username}`}
                        onChange={(e) => run(() => api.patch(`/users/${u.id}`, { role: e.target.value }))}
                      >
                        {ROLES.map((r) => (
                          <option key={r}>{r}</option>
                        ))}
                      </Select>
                    </Td>
                    <Td>
                      {u.disabled ? <Badge tone="warn">disabled</Badge> : <Badge tone="ok">active</Badge>}
                    </Td>
                    <Td className="text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => run(() => api.patch(`/users/${u.id}`, { disabled: !u.disabled }))}
                      >
                        {u.disabled ? 'Enable' : 'Disable'}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          const pw = window.prompt(`New password for ${u.username} (10+ characters)`);
                          if (pw) run(() => api.patch(`/users/${u.id}`, { password: pw }));
                        }}
                      >
                        Reset password
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-danger"
                        onClick={() =>
                          window.confirm(`Delete ${u.username}?`) && run(() => api.del(`/users/${u.id}`))
                        }
                      >
                        Delete
                      </Button>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
          <Card>
            <CardHeader title="Add a user" />
            <form
              className="flex flex-wrap gap-2 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  await api.post('/users', f);
                  setF({ username: '', password: '', role: 'viewer' });
                });
              }}
            >
              <Input
                className="w-48"
                value={f.username}
                onChange={(e) => setF({ ...f, username: e.target.value })}
                placeholder="Username"
                aria-label="Username"
                autoComplete="off"
              />
              <Input
                className="w-56"
                type="password"
                value={f.password}
                onChange={(e) => setF({ ...f, password: e.target.value })}
                placeholder="Password (10+ chars)"
                aria-label="Password"
                autoComplete="new-password"
              />
              <Select
                className="w-auto"
                value={f.role}
                onChange={(e) => setF({ ...f, role: e.target.value })}
                aria-label="Role"
              >
                {ROLES.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </Select>
              <Button type="submit" variant="secondary">
                <Plus /> Add user
              </Button>
            </form>
          </Card>
        </>
      )}
      {app.can('owner') ? <ShareLinksPanel scopes={['site', 'view']} /> : null}
    </div>
  );
}
