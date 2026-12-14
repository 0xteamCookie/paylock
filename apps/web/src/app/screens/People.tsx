import { useRef, useState } from 'react';
import { api } from '../../lib/api';
import { errText } from '../../lib/errors';
import { useLoad } from '../../lib/load';
import type { Person, Role } from '../../lib/types';
import { Badge, Banner, Button, DataTable, Dialog, EmptyState, Field, Input, Menu, Select, Skeleton, toast, useConfirm, type Column, type MenuItem } from '../../components';
import { Head, SettingsTabs } from '../ui';
import { useMe } from '../approval';
import { focusAfterRemoval } from '../focusAfterRemoval';

const ROLES: [Role, string][] = [['owner', 'Owner'], ['approver', 'Approver'], ['clerk', 'Clerk']];
const ROLE_LABEL = Object.fromEntries(ROLES) as Record<Role, string>;
const RANK: Record<Role, number> = { owner: 3, approver: 2, clerk: 1 };
const ROLE_HELP: Record<Role, string> = {
  owner: 'Everything, including people and settings.',
  approver: 'Starts runs and signs payments and bank changes.',
  clerk: 'Starts runs, syncs Xero and answers supplier queries. Cannot release payments.',
};
const clean = (e: unknown) => errText(e).replace(/^\d+ [^:]*: /, '').replace(/^\{"error":"(.*)"\}$/, '$1');

function InviteDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('clerk');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => { setEmail(''); setRole('clerk'); setError(null); onClose(); };
  const submit = async () => {
    const e = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) { setError('Enter a valid email address.'); return; }
    setBusy(true); setError(null);
    try {
      await api.invitePerson(e, role);
      toast.success(`Invited ${e}. They can sign in with an email code.`);
      onDone(); close();
    } catch (err) { setError(clean(err)); }
    setBusy(false);
  };

  return (
    <Dialog open={open} onClose={close} title="Invite person" description="They sign in with a code sent to this address." size="sm" busy={busy} onSubmit={() => void submit()}
      footer={<><Button type="button" onClick={close} disabled={busy}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Send invite</Button></>}>
      <Field label="Email" error={error} required>
        <Input type="email" name="email" autoComplete="off" data-autofocus value={email} onChange={(e) => { setEmail(e.target.value); setError(null); }} />
      </Field>
      <Field label="Role" hint={ROLE_HELP[role]}>
        <Select block value={role} onChange={setRole} options={ROLES.map(([value, label]) => ({ value, label }))} />
      </Field>
    </Dialog>
  );
}

export function People() {
  const me = useMe();
  const list = useLoad(() => api.listPeople(), []);
  const ask = useConfirm();
  const latest = useRef(list.data);
  latest.current = list.data;
  const [inviting, setInviting] = useState(false);
  const isOwner = me.data?.role === 'owner';
  const owners = list.data?.filter((p) => p.role === 'owner').length ?? 0;

  const changeRole = async (p: Person, next: Role) => {
    const demote = RANK[next] < RANK[p.role];
    const apply = async () => { await api.setPersonRole(p.email, next); toast.success(`${p.email} is now ${ROLE_LABEL[next]}.`); list.reload(); };
    if (!demote) {
      try { await apply(); } catch (e) { toast.error(clean(e)); }
      return;
    }
    await ask({ title: `Make ${p.email} ${ROLE_LABEL[next]}?`, body: `They lose the ${ROLE_LABEL[p.role]} role now. ${ROLE_HELP[next]}`, confirmLabel: `Make ${ROLE_LABEL[next]}`, action: () => apply().catch((e: unknown) => { throw new Error(clean(e)); }) });
  };

  const remove = (p: Person) => ask({
    title: `Remove ${p.email}?`, body: 'They are signed out and cannot sign in again without a new invite.', confirmLabel: 'Remove', tone: 'danger',
    action: () => api.removePerson(p.email).then(() => {
      const index = latest.current?.findIndex((x) => x.email === p.email) ?? 0;
      toast.success(`${p.email} was removed.`); list.reload();
      focusAfterRemoval({ rows: '.people-t tbody tr:not(.ui-tr-sk)', index, gone: () => !latest.current?.some((x) => x.email === p.email) });
    }).catch((e: unknown) => { throw new Error(clean(e)); }),
  });

  const actions = (p: Person): MenuItem[] => {
    const self = me.data?.email.toLowerCase() === p.email;
    const lastOwner = p.role === 'owner' && owners <= 1;
    const locked = self || lastOwner;
    return [
      ...ROLES.filter(([r]) => r !== p.role).map(([r, l]): MenuItem => ({ label: `Make ${l}`, onSelect: () => void changeRole(p, r), disabled: locked && RANK[r] < RANK[p.role] })),
      'separator',
      { label: 'Remove person', tone: locked ? undefined : 'danger', onSelect: () => void remove(p), disabled: locked },
    ];
  };

  const columns: Column<Person>[] = [
    { key: 'person', header: 'Person', cell: (p) => <>{p.name}{me.data?.email.toLowerCase() === p.email && ' (you)'}<span className="cell2">{p.email}</span><Badge className="people-st" tone={p.status === 'active' ? 'success' : 'muted'}>{p.status === 'active' ? 'Signed in' : 'Invited'}</Badge></>, sortValue: (p) => p.name },
    { key: 'role', header: 'Role', cell: (p) => ROLE_LABEL[p.role], sortValue: (p) => RANK[p.role] },
    ...(isOwner ? [{ key: 'actions', header: <span className="ui-sr">Actions</span>, align: 'right' as const, width: 64, cell: (p: Person) => <Menu icon label={`Actions for ${p.email}`} align="end" items={actions(p)} /> }] : []),
  ];

  return (
    <>
      <Head crumbs={[['Settings', '/app/settings'], ['People']]} title="People" sub="Who can sign in to this workspace, and what they can do."
        acts={<>{isOwner && <Button variant="primary" onClick={() => setInviting(true)}>Invite person</Button>}<SettingsTabs value="people" /></>} />
      {list.error && !list.data && <Banner tone="error" title="Could not load people." onRetry={list.reload}>{list.error}</Banner>}
      {!list.data && !list.error && <div className="pn"><Skeleton lines={5} /></div>}
      {list.data && (
        <div className="pn">
          <div className="tagbar"><span>People</span><em>{list.data.length}</em></div>
          <DataTable className="people-t" caption="People" rows={list.data} rowKey={(p) => p.email} columns={columns} empty={<span data-focus-empty tabIndex={-1}><EmptyState title="No one here yet" /></span>} />
        </div>
      )}
      {isOwner ? <InviteDialog open={inviting} onClose={() => setInviting(false)} onDone={list.reload} /> : <p className="hint">Only the workspace owner can invite, change roles or remove people.</p>}
    </>
  );
}
