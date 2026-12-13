import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { errText } from '../../lib/errors';
import { useLoad } from '../../lib/load';
import type { Role } from '../../lib/types';
import { Head, LoadError, SettingsTabs, Skeleton, St } from '../ui';
import { useMe } from '../approval';

const ROLES: [Role, string][] = [['owner', 'Owner'], ['approver', 'Approver'], ['clerk', 'Clerk']];
const ROLE_HELP: Record<Role, string> = {
  owner: 'Everything, including people and settings.',
  approver: 'Starts runs and signs payments and bank changes.',
  clerk: 'Starts runs, syncs Xero and answers supplier queries. Cannot release payments.',
};

export function People() {
  const me = useMe();
  const list = useLoad(() => api.listPeople(), []);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('clerk');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const isOwner = me.data?.role === 'owner';

  const run = async (f: () => Promise<unknown>, ok: string) => {
    setBusy(true); setMsg(null);
    try { await f(); setMsg({ ok: true, text: ok }); list.reload(); } catch (e) { setMsg({ ok: false, text: errText(e).replace(/^\d+ [^:]*: /, '').replace(/^\{"error":"(.*)"\}$/, '$1') }); }
    setBusy(false);
  };

  const invite = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await api.invitePerson(email.trim(), role); setEmail(''); }, `Invited. ${email.trim()} can now sign in with an email code.`);
  };

  return (
    <>
      <Head crumbs={[['Settings', '/app/settings'], ['People']]} title="People" sub="Who can sign in to this workspace, and what they can do." acts={<SettingsTabs value="people" />} />
      {list.error && !list.data && <LoadError error={list.error} retry={list.reload} />}
      {!list.data && !list.error && <div className="pn"><Skeleton lines={5} /></div>}
      {list.data && (
        <div className="pn">
          <div className="tagbar"><span>People</span><em>{list.data.length}</em></div>
          <table className="t">
            <thead><tr><th>Person</th><th>Role</th><th>Status</th><th /></tr></thead>
            <tbody>
              {list.data.map((p) => {
                const self = me.data?.email.toLowerCase() === p.email;
                return (
                  <tr key={p.email}>
                    <td>{p.name}{self && ' (you)'}<span className="cell2">{p.email}</span></td>
                    <td>
                      {isOwner ? (
                        <select className="sel" aria-label={`Role of ${p.email}`} value={p.role} disabled={busy} onChange={(e) => void run(() => api.setPersonRole(p.email, e.target.value as Role), `${p.email} is now ${e.target.value}.`)}>
                          {ROLES.map(([r, l]) => <option key={r} value={r}>{l}</option>)}
                        </select>
                      ) : ROLES.find(([r]) => r === p.role)![1]}
                    </td>
                    <td><St k={p.status === 'active' ? 'ok' : 'mu'}>{p.status === 'active' ? 'Signed in' : 'Invited'}</St></td>
                    <td style={{ textAlign: 'right' }}>
                      {isOwner && <button className="b" disabled={busy} onClick={() => { if (confirm(`Remove ${p.email}? They are signed out and cannot sign in again without a new invite.`)) void run(() => api.removePerson(p.email), `${p.email} was removed.`); }}>Remove</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {isOwner ? (
        <form className="pn" onSubmit={invite}>
          <div className="tagbar"><span>Invite someone</span></div>
          <div className="pb">
            <div className="rowf">
              <label className="fl" htmlFor="inv-email" style={{ margin: 0 }}>Email</label>
              <input id="inv-email" className="inp" type="email" required style={{ width: 'min(320px,100%)' }} value={email} onChange={(e) => setEmail(e.target.value)} />
              <label className="fl" htmlFor="inv-role" style={{ margin: 0 }}>Role</label>
              <select id="inv-role" className="sel" value={role} onChange={(e) => setRole(e.target.value as Role)}>
                {ROLES.map(([r, l]) => <option key={r} value={r}>{l}</option>)}
              </select>
              <button className="b pri" type="submit" disabled={busy || !email.trim()}>Send invite</button>
            </div>
            <p className="hint">{ROLE_HELP[role]} They sign in with a code sent to this address.</p>
            {msg && <p className={msg.ok ? 'hint' : 'err'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
          </div>
        </form>
      ) : (
        <p className="hint">Only the workspace owner can invite, change roles or remove people.</p>
      )}
    </>
  );
}
