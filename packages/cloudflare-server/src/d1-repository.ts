export type UserRole = 'ADMIN' | 'BASIC';

export type User = {
  id: string;
  userName: string;
  displayName: string;
  role: UserRole;
  enabled: boolean;
  owner: boolean;
};

export type CreateUser = {
  id: string;
  userName: string;
  displayName: string;
  role?: UserRole;
  enabled?: boolean;
  owner?: boolean;
};

export type BudgetFile = {
  id: string;
  currentGroupId: string | null;
  lifecycleRevision: number;
  snapshotRevision: number;
  snapshotKey: string | null;
  snapshotChecksum: string | null;
  syncVersion: string | null;
  encryptionMeta: string | null;
  encryptionKeyId: string | null;
  encryptionSalt: string | null;
  encryptionTest: string | null;
  name: string | null;
  ownerId: string | null;
  deleted: boolean;
};

export type CreateBudgetFile = {
  id: string;
  ownerId: string | null;
  name: string | null;
  currentGroupId?: string | null;
  syncVersion?: string | null;
  encryptionMeta?: string | null;
  encryptionKeyId?: string | null;
  encryptionSalt?: string | null;
  encryptionTest?: string | null;
  deleted?: boolean;
};

export type UpdateBudgetFile = Partial<
  Pick<
    BudgetFile,
    | 'currentGroupId'
    | 'syncVersion'
    | 'encryptionMeta'
    | 'encryptionKeyId'
    | 'encryptionSalt'
    | 'encryptionTest'
    | 'name'
    | 'deleted'
  >
>;

export type Session = {
  tokenHash: string;
  userId: string;
  authMethod: string;
  expiresAt: number;
};

export type PasswordAuth = {
  id: string;
  userId: string;
  credential: string;
  user: User;
};

export type SessionWithUser = Session & {
  user: User;
};

type UserRow = {
  id: string;
  user_name: string;
  display_name: string;
  role: UserRole;
  enabled: number;
  owner: number;
};

type FileRow = {
  id: string;
  current_group_id: string | null;
  lifecycle_revision: number;
  snapshot_revision: number;
  snapshot_key: string | null;
  snapshot_checksum: string | null;
  sync_version: string | null;
  encryption_meta: string | null;
  encryption_key_id: string | null;
  encryption_salt: string | null;
  encryption_test: string | null;
  name: string | null;
  owner_id: string | null;
  deleted_at: string | null;
};

type SessionRow = {
  token_hash: string;
  user_id: string;
  auth_method: string;
  expires_at: number;
};

type AuthMethodRow = {
  auth_id: string;
  user_id: string;
  credential: string;
};

type FileAccessRow = {
  user_id: string;
  user_name: string;
  display_name: string;
  have_access: number;
  owner: number;
};

export class D1Repository {
  constructor(private readonly database: D1Database) {}

  async createUser(user: CreateUser): Promise<void> {
    await this.database
      .prepare(
        `INSERT INTO users (id, user_name, display_name, role, enabled, owner)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        user.id,
        user.userName,
        user.displayName,
        user.role ?? 'BASIC',
        user.enabled === false ? 0 : 1,
        user.owner === true ? 1 : 0,
      )
      .run();
  }

  async getUser(userId: string): Promise<User | null> {
    const row = await this.database
      .prepare('SELECT * FROM users WHERE id = ?')
      .bind(userId)
      .first<UserRow>();
    return row === null ? null : toUser(row);
  }

  async getUserByUserName(userName: string): Promise<User | null> {
    const row = await this.database
      .prepare('SELECT * FROM users WHERE user_name = ?')
      .bind(userName)
      .first<UserRow>();
    return row === null ? null : toUser(row);
  }

  async getOwnerCount(): Promise<number> {
    const row = await this.database
      .prepare(
        "SELECT COUNT(*) AS count FROM users WHERE user_name <> '' AND owner = 1",
      )
      .first<{ count: number }>();
    return row?.count ?? 0;
  }

  async listUsers(): Promise<User[]> {
    const { results } = await this.database
      .prepare("SELECT * FROM users WHERE user_name <> '' ORDER BY id")
      .all<UserRow>();
    return results.map(toUser);
  }

  async updateUser(
    userId: string,
    update: Partial<
      Pick<User, 'userName' | 'displayName' | 'role' | 'enabled'>
    >,
  ): Promise<User | null> {
    const assignments: string[] = [];
    const values: (string | number)[] = [];

    if (update.userName !== undefined) {
      assignments.push('user_name = ?');
      values.push(update.userName);
    }
    if (update.displayName !== undefined) {
      assignments.push('display_name = ?');
      values.push(update.displayName);
    }
    if (update.role !== undefined) {
      assignments.push('role = ?');
      values.push(update.role);
    }
    if (update.enabled !== undefined) {
      assignments.push('enabled = ?');
      values.push(update.enabled ? 1 : 0);
    }

    if (assignments.length === 0) {
      return this.getUser(userId);
    }

    const statements = [
      this.database
        .prepare(`UPDATE users SET ${assignments.join(', ')} WHERE id = ?`)
        .bind(...values, userId),
    ];
    if (update.enabled === false) {
      statements.push(
        this.database
          .prepare('DELETE FROM sessions WHERE user_id = ?')
          .bind(userId),
      );
    }
    await this.database.batch(statements);
    return this.getUser(userId);
  }

  async createSession(session: Session): Promise<void> {
    await this.database
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, auth_method, expires_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(
        session.tokenHash,
        session.userId,
        session.authMethod,
        session.expiresAt,
      )
      .run();
  }

  async deleteUser(userId: string): Promise<boolean> {
    const user = await this.getUser(userId);
    if (user === null || user.owner) {
      return false;
    }

    await this.database.batch([
      this.database
        .prepare('DELETE FROM file_access WHERE user_id = ?')
        .bind(userId),
      this.database
        .prepare('DELETE FROM sessions WHERE user_id = ?')
        .bind(userId),
      this.database
        .prepare('DELETE FROM users WHERE id = ? AND owner = 0')
        .bind(userId),
    ]);
    return true;
  }

  async findOwner(): Promise<User | null> {
    const row = await this.database
      .prepare('SELECT * FROM users WHERE owner = 1 ORDER BY id LIMIT 1')
      .first<UserRow>();
    return row === null ? null : toUser(row);
  }

  async getPasswordAuth(): Promise<PasswordAuth | null> {
    const row = await this.database
      .prepare(
        `SELECT auth_methods.id AS auth_id, auth_methods.user_id,
                auth_methods.credential,
                users.*
         FROM auth_methods
         JOIN users ON users.id = auth_methods.user_id
         WHERE auth_methods.method = 'password' AND users.owner = 1
         ORDER BY auth_methods.created_at, auth_methods.id LIMIT 1`,
      )
      .first<AuthMethodRow & UserRow & { credential: string }>();
    if (row === null) return null;
    return {
      id: row.auth_id,
      userId: row.user_id,
      credential: row.credential,
      user: toUser(row),
    };
  }

  async setPasswordAuth(userId: string, credential: string): Promise<void> {
    await this.database
      .prepare(
        `INSERT INTO auth_methods (id, user_id, method, credential)
         VALUES (?, ?, 'password', ?)
         ON CONFLICT (user_id, method)
         DO UPDATE SET credential = excluded.credential,
           updated_at = CURRENT_TIMESTAMP`,
      )
      .bind(crypto.randomUUID(), userId, credential)
      .run();
  }

  async getSessionWithUser(tokenHash: string): Promise<SessionWithUser | null> {
    const row = await this.database
      .prepare(
        `SELECT sessions.token_hash, sessions.user_id, sessions.auth_method,
                sessions.expires_at,
                users.id AS user_record_id, users.user_name, users.display_name,
                users.role, users.enabled, users.owner
         FROM sessions
         JOIN users ON users.id = sessions.user_id
         WHERE sessions.token_hash = ?`,
      )
      .bind(tokenHash)
      .first<SessionRow & UserRow & { user_record_id: string }>();
    if (row === null) return null;
    return {
      tokenHash: row.token_hash,
      userId: row.user_id,
      authMethod: row.auth_method,
      expiresAt: row.expires_at,
      user: {
        id: row.user_record_id,
        userName: row.user_name,
        displayName: row.display_name,
        role: row.role,
        enabled: row.enabled === 1,
        owner: row.owner === 1,
      },
    };
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.database
      .prepare('DELETE FROM sessions WHERE token_hash = ?')
      .bind(tokenHash)
      .run();
  }

  async deleteSessionsForUser(
    userId: string,
    exceptTokenHash?: string,
  ): Promise<void> {
    if (exceptTokenHash === undefined) {
      await this.database
        .prepare('DELETE FROM sessions WHERE user_id = ?')
        .bind(userId)
        .run();
      return;
    }
    await this.database
      .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?')
      .bind(userId, exceptTokenHash)
      .run();
  }

  async getValidSession(
    tokenHash: string,
    nowInSeconds: number,
  ): Promise<Session | null> {
    const row = await this.database
      .prepare(
        `SELECT token_hash, user_id, auth_method, expires_at
         FROM sessions JOIN users ON users.id = sessions.user_id
         WHERE token_hash = ? AND users.enabled = 1
           AND (expires_at = -1 OR expires_at > ?)`,
      )
      .bind(tokenHash, nowInSeconds)
      .first<SessionRow>();
    return row === null ? null : toSession(row);
  }

  async createFile(file: CreateBudgetFile): Promise<void> {
    await this.database
      .prepare(
        `INSERT INTO budget_files (
          id, current_group_id, sync_version, encryption_meta, encryption_key_id,
          encryption_salt, encryption_test, name, owner_id, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        file.id,
        file.currentGroupId ?? null,
        file.syncVersion ?? null,
        file.encryptionMeta ?? null,
        file.encryptionKeyId ?? null,
        file.encryptionSalt ?? null,
        file.encryptionTest ?? null,
        file.name,
        file.ownerId,
        file.deleted === true ? new Date().toISOString() : null,
      )
      .run();
  }

  async getFile(fileId: string): Promise<BudgetFile | null> {
    const file = await this.getRawFile(fileId);
    return file?.deleted === false ? file : null;
  }

  async getRawFile(fileId: string): Promise<BudgetFile | null> {
    const row = await this.database
      .prepare('SELECT * FROM budget_files WHERE id = ?')
      .bind(fileId)
      .first<FileRow>();
    return row === null ? null : toBudgetFile(row);
  }

  async updateFile(
    fileId: string,
    update: UpdateBudgetFile,
  ): Promise<BudgetFile | null> {
    const assignments: string[] = [];
    const values: (string | null)[] = [];
    const columns = [
      ['currentGroupId', 'current_group_id'],
      ['syncVersion', 'sync_version'],
      ['encryptionMeta', 'encryption_meta'],
      ['encryptionKeyId', 'encryption_key_id'],
      ['encryptionSalt', 'encryption_salt'],
      ['encryptionTest', 'encryption_test'],
      ['name', 'name'],
    ] as const;

    for (const [property, column] of columns) {
      const value = update[property];
      if (value !== undefined) {
        assignments.push(`${column} = ?`);
        values.push(value);
      }
    }
    if (update.deleted !== undefined) {
      assignments.push('deleted_at = ?');
      values.push(update.deleted ? new Date().toISOString() : null);
    }
    if (assignments.length === 0) {
      return this.getRawFile(fileId);
    }

    await this.database
      .prepare(
        `UPDATE budget_files SET ${assignments.join(', ')},
         updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      )
      .bind(...values, fileId)
      .run();
    return this.getRawFile(fileId);
  }

  async listAccessibleFiles(
    userId: string,
    limit = 1000,
  ): Promise<BudgetFile[]> {
    const { results } = await this.database
      .prepare(
        `SELECT budget_files.*
         FROM budget_files JOIN users ON users.id = ?
         WHERE budget_files.deleted_at IS NULL
           AND (users.role = 'ADMIN' OR budget_files.owner_id = ? OR EXISTS (
             SELECT 1 FROM file_access
             WHERE file_access.file_id = budget_files.id AND file_access.user_id = ?
           ))
          ORDER BY budget_files.id
          LIMIT ?`,
      )
      .bind(userId, userId, userId, limit)
      .all<FileRow>();
    return results.map(toBudgetFile);
  }

  async hasFileAccess(fileId: string, userId: string): Promise<boolean> {
    const row = await this.database
      .prepare(
        `SELECT 1
         FROM budget_files JOIN users ON users.id = ?
         WHERE budget_files.id = ? AND budget_files.deleted_at IS NULL
           AND (users.role = 'ADMIN' OR budget_files.owner_id = ? OR EXISTS (
             SELECT 1 FROM file_access
             WHERE file_access.file_id = budget_files.id AND file_access.user_id = ?
           ))`,
      )
      .bind(userId, fileId, userId, userId)
      .first();
    return row !== null;
  }

  async grantFileAccess(fileId: string, userId: string): Promise<void> {
    await this.database
      .prepare('INSERT INTO file_access (file_id, user_id) VALUES (?, ?)')
      .bind(fileId, userId)
      .run();
  }

  async revokeFileAccess(fileId: string, userId: string): Promise<void> {
    await this.database
      .prepare('DELETE FROM file_access WHERE file_id = ? AND user_id = ?')
      .bind(fileId, userId)
      .run();
  }

  async revokeAllFileAccess(userId: string): Promise<void> {
    await this.database
      .prepare('DELETE FROM file_access WHERE user_id = ?')
      .bind(userId)
      .run();
  }

  async transferFileOwnership(
    fileId: string,
    ownerId: string,
  ): Promise<boolean> {
    await this.assertUserExists(ownerId);
    const result = await this.database
      .prepare('UPDATE budget_files SET owner_id = ? WHERE id = ?')
      .bind(ownerId, fileId)
      .run();
    return result.meta.changes === 1;
  }

  async transferAllFileOwnership(
    previousOwnerId: string,
    ownerId: string,
  ): Promise<void> {
    await this.assertUserExists(ownerId);
    await this.database
      .prepare('UPDATE budget_files SET owner_id = ? WHERE owner_id = ?')
      .bind(ownerId, previousOwnerId)
      .run();
  }

  async listFileAccess(fileId: string): Promise<
    {
      userId: string;
      userName: string;
      displayName: string;
      haveAccess: boolean;
      owner: boolean;
    }[]
  > {
    const { results } = await this.database
      .prepare(
        `SELECT users.id AS user_id, users.user_name, users.display_name,
                EXISTS(
                  SELECT 1 FROM file_access
                  WHERE file_access.file_id = ? AND file_access.user_id = users.id
                ) AS have_access,
                EXISTS(
                  SELECT 1 FROM budget_files
                  WHERE budget_files.id = ? AND budget_files.owner_id = users.id
                ) AS owner
         FROM users
         WHERE users.enabled = 1 AND users.user_name <> ''
         ORDER BY users.id`,
      )
      .bind(fileId, fileId)
      .all<FileAccessRow>();
    return results.map(row => ({
      userId: row.user_id,
      userName: row.user_name,
      displayName: row.display_name,
      haveAccess: row.have_access === 1,
      owner: row.owner === 1,
    }));
  }

  async getServerPrefs(): Promise<Record<string, string | null>> {
    const { results } = await this.database
      .prepare('SELECT key, value FROM server_prefs')
      .all<{ key: string; value: string | null }>();
    return Object.fromEntries(results.map(row => [row.key, row.value]));
  }

  async setServerPrefs(prefs: Record<string, string | null>): Promise<void> {
    await this.database.batch(
      Object.entries(prefs).map(([key, value]) =>
        this.database
          .prepare(
            `INSERT INTO server_prefs (key, value) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value,
             updated_at = CURRENT_TIMESTAMP`,
          )
          .bind(key, value),
      ),
    );
  }

  private async assertUserExists(userId: string): Promise<void> {
    if ((await this.getUser(userId)) === null) {
      throw new Error('New owner not found');
    }
  }
}

function toUser(row: UserRow): User {
  return {
    id: row.id,
    userName: row.user_name,
    displayName: row.display_name,
    role: row.role,
    enabled: row.enabled === 1,
    owner: row.owner === 1,
  };
}

function toSession(row: SessionRow): Session {
  return {
    tokenHash: row.token_hash,
    userId: row.user_id,
    authMethod: row.auth_method,
    expiresAt: row.expires_at,
  };
}

function toBudgetFile(row: FileRow): BudgetFile {
  return {
    id: row.id,
    currentGroupId: row.current_group_id,
    lifecycleRevision: row.lifecycle_revision,
    snapshotRevision: row.snapshot_revision,
    snapshotKey: row.snapshot_key,
    snapshotChecksum: row.snapshot_checksum,
    syncVersion: row.sync_version,
    encryptionMeta: row.encryption_meta,
    encryptionKeyId: row.encryption_key_id,
    encryptionSalt: row.encryption_salt,
    encryptionTest: row.encryption_test,
    name: row.name,
    ownerId: row.owner_id,
    deleted: row.deleted_at !== null,
  };
}
