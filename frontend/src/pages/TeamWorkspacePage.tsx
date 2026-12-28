import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, LogIn, ShieldCheck, UserPlus, Users } from 'lucide-react';
import { toast } from 'sonner';
import { cloudClient } from '../api/cloudClient';

export function TeamWorkspacePage() {
  const qc = useQueryClient();
  const [teamName, setTeamName] = React.useState('');
  const [inviteToken, setInviteToken] = React.useState('');
  const [inviteRole, setInviteRole] = React.useState<'admin' | 'operator' | 'viewer'>('operator');
  const [createdInvite, setCreatedInvite] = React.useState<string | null>(null);
  const [selectedTeamId, setSelectedTeamId] = React.useState<string>(() => localStorage.getItem('fc_team_id') || '');

  const meQuery = useQuery({
    queryKey: ['cloud-me'],
    queryFn: cloudClient.getMe,
    retry: false,
  });

  const teams = meQuery.data?.teams || [];
  const activeTeamId = selectedTeamId || teams[0]?.id || '';

  React.useEffect(() => {
    if (activeTeamId) localStorage.setItem('fc_team_id', activeTeamId);
  }, [activeTeamId]);

  const membersQuery = useQuery({
    queryKey: ['cloud-members', activeTeamId],
    queryFn: () => cloudClient.listMembers(activeTeamId),
    enabled: Boolean(activeTeamId),
  });

  const auditQuery = useQuery({
    queryKey: ['cloud-audit', activeTeamId],
    queryFn: () => cloudClient.listAudit(activeTeamId),
    enabled: Boolean(activeTeamId),
  });

  const usageQuery = useQuery({
    queryKey: ['cloud-usage', activeTeamId],
    queryFn: () => cloudClient.getUsage(activeTeamId),
    enabled: Boolean(activeTeamId),
  });

  const createTeamMut = useMutation({
    mutationFn: () => cloudClient.createTeam(teamName),
    onSuccess: (t) => {
      setTeamName('');
      setSelectedTeamId(t.id);
      toast.success(`Workspace "${t.name}" created`);
      void qc.invalidateQueries({ queryKey: ['cloud-me'] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const acceptInviteMut = useMutation({
    mutationFn: () => cloudClient.acceptInvitation(inviteToken),
    onSuccess: (res) => {
      setInviteToken('');
      setSelectedTeamId(res.team_id);
      toast.success(`Joined workspace as ${res.role}`);
      void qc.invalidateQueries({ queryKey: ['cloud-me'] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const createInviteMut = useMutation({
    mutationFn: () => cloudClient.createInvitation(activeTeamId, inviteRole),
    onSuccess: (res) => {
      setCreatedInvite(res.token);
      toast.success('One-time invitation token generated');
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (meQuery.isError) {
    return (
      <div className="content">
        <div className="title">
          <div>
            <span className="eyebrow">TEAM CONTROL PLANE · GITHUB OAUTH</span>
            <h1>Sign in to FailoverCheck Cloud</h1>
            <p>
              Manage team workspaces, PostgreSQL environments, native Linux agents, and D1-bounded evidence reports.
            </p>
          </div>
          <a className="primary" href={cloudClient.githubLoginUrl('/team')}>
            <LogIn size={15} /> Sign in with GitHub
          </a>
        </div>
        <div className="notice">
          <div className="noticeicon">
            <ShieldCheck size={16} />
          </div>
          <div>
            <b>Zero-secret architecture</b>
            <p>
              GitHub OAuth sessions use HttpOnly cookies with CSRF protection. Database passwords and DSNs never leave your infrastructure.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="content">
      <div className="title">
        <div>
          <span className="eyebrow">TEAM WORKSPACE &amp; RBAC</span>
          <h1>Team &amp; Access Control</h1>
          <p>
            Signed in as <b>{meQuery.data?.user.github_login || '...'}</b>
          </p>
        </div>
        {teams.length > 0 && (
          <select
            className="select-input"
            value={activeTeamId}
            onChange={(e) => setSelectedTeamId(e.target.value)}
            aria-label="Active workspace"
          >
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.role})
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="dashgrid">
        <section className="panel">
          <div className="panelhead">
            <h2>Create Workspace</h2>
            <span>OWNER BOOTSTRAP</span>
          </div>
          <div className="topo-wrap form-grid">
            <label className="form-field">
              Workspace Name
              <input
                value={teamName}
                onChange={(e) => setTeamName(e.target.value)}
                placeholder="e.g. Core Payments SRE"
              />
            </label>
            <button
              className="primary"
              disabled={!teamName.trim() || createTeamMut.isPending}
              onClick={() => createTeamMut.mutate()}
            >
              <Users size={14} /> Create Team
            </button>
          </div>
        </section>

        <section className="panel">
          <div className="panelhead">
            <h2>Join via Invitation Token</h2>
            <span>ONE-TIME · EXPIRING</span>
          </div>
          <div className="topo-wrap form-grid">
            <label className="form-field">
              Invitation Token
              <input
                value={inviteToken}
                onChange={(e) => setInviteToken(e.target.value)}
                placeholder="Paste invitation token"
              />
            </label>
            <button
              className="btn-secondary"
              disabled={!inviteToken.trim() || acceptInviteMut.isPending}
              onClick={() => acceptInviteMut.mutate()}
            >
              <KeyRound size={14} /> Accept Invite
            </button>
          </div>
        </section>
      </div>

      {activeTeamId && (
        <>
          <section className="panel">
            <div className="panelhead">
              <h2>Members &amp; Invitations</h2>
              <span>ROLE-BASED ACCESS</span>
            </div>
            <div className="topo-wrap form-grid" style={{ borderBottom: '1px solid var(--line)' }}>
              <label className="form-field">
                Invite Role
                <select
                  className="select-input"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as 'admin' | 'operator' | 'viewer')}
                >
                  <option value="viewer">viewer (read-only)</option>
                  <option value="operator">operator (run approved tests)</option>
                  <option value="admin">admin (manage agents &amp; approve)</option>
                </select>
              </label>
              <button className="primary" onClick={() => createInviteMut.mutate()}>
                <UserPlus size={14} /> Generate Invite Link
              </button>
            </div>
            {createdInvite && (
              <div className="notice" style={{ margin: 14 }}>
                <div>
                  <b>One-time invitation token (expires in 48h):</b>
                  <p className="mono">{createdInvite}</p>
                </div>
              </div>
            )}
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>GitHub Login</th>
                    <th>Display Name</th>
                    <th>Role</th>
                  </tr>
                </thead>
                <tbody>
                  {(membersQuery.data?.members || []).map((m) => (
                    <tr key={m.id}>
                      <td className="mono">{m.github_login}</td>
                      <td>{m.display_name}</td>
                      <td>
                        <span className="state-tag">{m.role}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <div className="dashgrid">
            <section className="panel">
              <div className="panelhead">
                <h2>Free-Tier Usage &amp; D1 Artifact Storage</h2>
                <span>QUOTA GUARD</span>
              </div>
              <div className="topo-wrap">
                <div className="checkrow">
                  <span>Stored Reports (D1 Bounded)</span>
                  <b>{usageQuery.data?.team_report_count ?? 0} reports</b>
                </div>
                <div className="checkrow">
                  <span>D1 Artifact Bytes Used</span>
                  <b>
                    {((usageQuery.data?.team_d1_artifact_bytes ?? 0) / (1024 * 1024)).toFixed(2)} MB /{' '}
                    {((usageQuery.data?.caps.d1ArtifactsMaxBytes ?? 0) / (1024 * 1024)).toFixed(0)} MB cap
                  </b>
                </div>
              </div>
            </section>

            <section className="panel">
              <div className="panelhead">
                <h2>Recent Audit Events</h2>
                <span>IMMUTABLE LOG</span>
              </div>
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Action</th>
                      <th>Target</th>
                      <th>Timestamp</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(auditQuery.data?.events || []).slice(0, 8).map((ev) => (
                      <tr key={ev.id}>
                        <td className="mono">{ev.action}</td>
                        <td className="mono">{ev.target_type}</td>
                        <td className="mono">{ev.created_at.slice(0, 19)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
