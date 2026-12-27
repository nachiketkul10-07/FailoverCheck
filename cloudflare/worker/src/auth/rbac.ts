import { HttpError, TeamRole } from '../types';

const ROLE_RANK: Record<TeamRole, number> = {
  viewer: 1,
  operator: 2,
  admin: 3,
  owner: 4,
};

export function hasMinRole(actual: TeamRole, required: TeamRole): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

export async function requireTeamRole(
  db: D1Database,
  userId: string,
  teamId: string,
  minRole: TeamRole
): Promise<TeamRole> {
  const row = await db
    .prepare('SELECT role FROM memberships WHERE team_id = ? AND user_id = ?')
    .bind(teamId, userId)
    .first<{ role: TeamRole }>();

  if (!row) {
    throw new HttpError(403, 'forbidden_team_access', 'You are not a member of this workspace');
  }
  if (!hasMinRole(row.role, minRole)) {
    throw new HttpError(403, 'insufficient_role', `Requires ${minRole} role or higher`);
  }
  return row.role;
}
