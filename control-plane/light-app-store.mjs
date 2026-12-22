import { createHash } from 'node:crypto'

export const appRunTokenHash = token => createHash('sha256').update(token).digest('hex')

export class LightAppStore {
  constructor(pool) {
    this.pool = pool
  }

  async init() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS light_apps (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        instance_id uuid NOT NULL REFERENCES instances(id),
        name text NOT NULL,
        draft jsonb NOT NULL,
        revision integer NOT NULL DEFAULT 1,
        active_version integer,
        online boolean NOT NULL DEFAULT false,
        operations jsonb NOT NULL DEFAULT '{}',
        audience uuid[] NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE light_apps ADD COLUMN IF NOT EXISTS access_mode text NOT NULL DEFAULT 'login'
        CHECK (access_mode IN ('login','link'));
      ALTER TABLE light_apps ADD COLUMN IF NOT EXISTS draft_operations jsonb;
      ALTER TABLE light_apps ADD COLUMN IF NOT EXISTS libraries text[] NOT NULL DEFAULT '{}';
      ALTER TABLE light_apps ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
      ALTER TABLE light_apps ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES users(id);
      CREATE INDEX IF NOT EXISTS light_apps_space_idx ON light_apps(instance_id);
      CREATE TABLE IF NOT EXISTS light_app_releases (
        app_id uuid NOT NULL REFERENCES light_apps(id),
        version integer NOT NULL,
        files jsonb NOT NULL,
        operations jsonb NOT NULL,
        actor_id uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (app_id, version)
      );
      ALTER TABLE light_app_releases ADD COLUMN IF NOT EXISTS libraries text[] NOT NULL DEFAULT '{}';
      ALTER TABLE light_app_releases ADD COLUMN IF NOT EXISTS access_mode text NOT NULL DEFAULT 'login'
        CHECK (access_mode IN ('login','link'));
      CREATE TABLE IF NOT EXISTS light_app_development (
        app_id uuid NOT NULL REFERENCES light_apps(id),
        user_id uuid NOT NULL REFERENCES users(id),
        session_id uuid NOT NULL DEFAULT gen_random_uuid(),
        request_id uuid NOT NULL DEFAULT gen_random_uuid(),
        requirement text NOT NULL,
        created boolean NOT NULL DEFAULT false,
        seeded boolean NOT NULL DEFAULT false,
        PRIMARY KEY (app_id,user_id)
      );
      CREATE TABLE IF NOT EXISTS light_app_calls (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        app_id uuid NOT NULL REFERENCES light_apps(id),
        actor_id uuid NOT NULL REFERENCES users(id),
        version integer NOT NULL,
        operation text NOT NULL,
        target jsonb NOT NULL,
        status text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE light_app_calls ALTER COLUMN actor_id DROP NOT NULL;
      ALTER TABLE light_app_calls ADD COLUMN IF NOT EXISTS api_run_id uuid REFERENCES api_runs(id);
      ALTER TABLE light_app_calls ADD COLUMN IF NOT EXISTS lookup_hash text;
      CREATE UNIQUE INDEX IF NOT EXISTS light_app_calls_run_idx ON light_app_calls(api_run_id) WHERE api_run_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS light_app_calls_recent_idx ON light_app_calls(app_id, created_at DESC);
    `)
  }

  async list(user, options) {
    const viewer = [user.id, user.tenantId, user.role === 'platform_admin', user.appAdmin === true]
    const visible = `FROM light_apps a JOIN instances i ON i.id=a.instance_id
      LEFT JOIN instance_members m ON m.instance_id=i.id AND m.user_id=$1
      WHERE a.deleted_at IS NULL AND i.deleted_at IS NULL AND i.status<>'deleting'
        AND ($3 OR (i.tenant_id=$2 AND ($4 OR m.user_id IS NOT NULL OR (a.online AND $1=ANY(a.audience)))))`
    const columns = `a.id,a.name,a.instance_id AS "instanceId",i.name AS "spaceName",
      a.active_version AS version,a.online,
      ($3 OR $4 OR m.access_role IN ('owner','operator')) IS TRUE AS "canPublish",
      ($3 OR m.user_id IS NOT NULL) AS "canDevelop"`
    const order = 'ORDER BY a.created_at DESC,a.id DESC'
    if (!options) return (await this.pool.query(`SELECT ${columns} ${visible} ${order} LIMIT 200`, viewer)).rows

    const { instanceId, query, status, page, pageSize, includeSpaces } = options
    const filtered = `${visible}
      AND ($5::uuid IS NULL OR a.instance_id=$5)
      AND ($6='' OR strpos(lower(a.name), lower($6))>0 OR strpos(lower(i.name), lower($6))>0)
      AND ($7='all' OR ($7='live' AND a.online) OR ($7='draft' AND NOT a.online AND COALESCE(a.active_version,0)=0))`
    const [results, spaces] = await Promise.all([
      this.pool.query(`
        WITH bounds AS (
          SELECT count(*)::int AS total, LEAST($8::int, GREATEST(1, CEIL(count(*)::numeric / $9::int)::int)) AS page
          ${filtered}
        )
        SELECT bounds.total,bounds.page,result.*
        FROM bounds LEFT JOIN LATERAL (
          SELECT ${columns},a.created_at
          ${filtered} ${order}
          LIMIT $9 OFFSET (bounds.page - 1) * $9
        ) result ON true
        ORDER BY result.created_at DESC,result.id DESC`, [...viewer, instanceId, query, status, page, pageSize]),
      includeSpaces
        ? this.pool.query(`SELECT DISTINCT i.id,i.name ${visible} ORDER BY i.name,i.id`, viewer)
        : null,
    ])
    return {
      apps: results.rows.filter(row => row.id).map(({ total, page, created_at, ...app }) => app),
      total: results.rows[0].total, page: results.rows[0].page, pageSize,
      ...(spaces && { filterSpaces: spaces.rows }),
    }
  }

  async forSpace(instanceId) {
    const { rows } = await this.pool.query(
      'SELECT id,name,revision FROM light_apps WHERE instance_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC', [instanceId],
    )
    return rows
  }

  async get(id) {
    return (await this.pool.query(`
      SELECT a.*, i.tenant_id, i.name AS space_name
      FROM light_apps a JOIN instances i ON i.id=a.instance_id
      WHERE a.id=$1 AND a.deleted_at IS NULL AND i.deleted_at IS NULL AND i.status<>'deleting'`, [id])).rows[0]
  }

  async create(instanceId, name, files) {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SELECT id FROM instances WHERE id=$1 FOR UPDATE', [instanceId])
      const result = await client.query(`
        INSERT INTO light_apps(instance_id,name,draft)
        SELECT i.id,$2,$3 FROM instances i WHERE i.id=$1 AND i.deleted_at IS NULL AND i.status<>'deleting'
          AND (SELECT count(*) FROM light_apps WHERE instance_id=i.id AND deleted_at IS NULL)<20 RETURNING id`,
      [instanceId, name, JSON.stringify(files)])
      await client.query('COMMIT')
      return result.rows[0]
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async saveDraft(id, revision, files, operations, libraries) {
    return (await this.pool.query(`
      UPDATE light_apps SET draft=$3,revision=revision+1,libraries=COALESCE($5::text[],libraries),
        draft_operations=CASE WHEN $4::jsonb IS NULL THEN draft_operations
          WHEN $4::jsonb=operations THEN NULL ELSE $4::jsonb END
      WHERE id=$1 AND revision=$2 AND deleted_at IS NULL AND EXISTS (
        SELECT 1 FROM instances i WHERE i.id=light_apps.instance_id AND i.deleted_at IS NULL AND i.status<>'deleting'
      ) RETURNING revision,draft_operations IS NOT NULL AS "pendingCapabilities"`,
    [id, revision, JSON.stringify(files), operations === undefined ? null : JSON.stringify(operations), libraries ?? null])).rows[0]
  }

  async configure(id, operations, audience, revision, accessMode) {
    return (await this.pool.query(`
      UPDATE light_apps SET operations=$2,draft_operations=NULL,audience=$3,access_mode=$5,revision=revision+1
      WHERE id=$1 AND revision=$4 AND deleted_at IS NULL RETURNING revision`,
    [id, JSON.stringify(operations), audience, revision, accessMode])).rows[0]
  }

  async publish(id, revision, actorId) {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const app = (await client.query('SELECT revision,draft_operations FROM light_apps WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [id])).rows[0]
      if (app?.revision !== revision) {
        await client.query('ROLLBACK')
        return
      }
      if (app.draft_operations !== null) {
        throw Object.assign(new Error('请先在访问与能力中确认空间登记的能力'), { status: 409 })
      }
      const { rows } = await client.query(`
        INSERT INTO light_app_releases(app_id,version,files,operations,actor_id,access_mode,libraries)
        SELECT id,(SELECT COALESCE(max(version),0)+1 FROM light_app_releases WHERE app_id=$1),draft,operations,$2,access_mode,libraries
        FROM light_apps WHERE id=$1 RETURNING version`, [id, actorId])
      const { version } = rows[0]
      await client.query('UPDATE light_apps SET active_version=$2,online=true,revision=revision+1 WHERE id=$1', [id, version])
      await client.query('COMMIT')
      return version
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async release(id, version) {
    return (await this.pool.query(`
      SELECT r.files,r.operations,r.access_mode,r.libraries FROM light_app_releases r
      JOIN light_apps a ON a.id=r.app_id
      WHERE r.app_id=$1 AND r.version=$2 AND a.deleted_at IS NULL`, [id, version])).rows[0]
  }

  async activate(id, version) {
    return (await this.pool.query(`
      UPDATE light_apps SET active_version=$2,online=true WHERE id=$1 AND deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM light_app_releases WHERE app_id=$1 AND version=$2)`, [id, version])).rowCount > 0
  }

  async offline(id) {
    return (await this.pool.query('UPDATE light_apps SET online=false WHERE id=$1 AND deleted_at IS NULL', [id])).rowCount > 0
  }

  async remove(id, revision, actorId, isAdmin) {
    return (await this.pool.query(`
      UPDATE light_apps a SET deleted_at=now(),deleted_by=$3,online=false,revision=a.revision+1
      WHERE a.id=$1 AND a.revision=$2 AND a.deleted_at IS NULL
        AND ($4 OR EXISTS (
          SELECT 1 FROM instance_members m
          WHERE m.instance_id=a.instance_id AND m.user_id=$3 AND m.access_role='owner'
        ))`,
    [id, revision, actorId, isAdmin])).rowCount > 0
  }

  async releases(id) {
    return (await this.pool.query(`
      SELECT version,created_at AS "createdAt" FROM light_app_releases WHERE app_id=$1 ORDER BY version DESC LIMIT 50`, [id])).rows
  }

  async skillCatalogSession(appId) {
    const { rows } = await this.pool.query(`
      SELECT session_id FROM light_app_development
      WHERE app_id=$1 AND seeded ORDER BY user_id LIMIT 1`, [appId])
    return rows[0]?.session_id
  }

  async development(appId, userId) {
    return (await this.pool.query(
      'SELECT session_id AS "sessionId",seeded FROM light_app_development WHERE app_id=$1 AND user_id=$2',
      [appId, userId],
    )).rows[0]
  }

  async develop(appId, userId, requirement, run, sessionExists) {
    if (requirement) {
      await this.pool.query(`
        INSERT INTO light_app_development(app_id,user_id,requirement)
        SELECT id,$2,$3 FROM light_apps WHERE id=$1 AND deleted_at IS NULL
        ON CONFLICT(app_id,user_id) DO NOTHING`, [appId, userId, requirement])
    }
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const { rows } = await client.query(`
        SELECT session_id AS "sessionId",request_id AS "requestId",requirement,created,seeded
        FROM light_app_development d WHERE app_id=$1 AND user_id=$2
          AND EXISTS (SELECT 1 FROM light_apps a WHERE a.id=d.app_id AND a.deleted_at IS NULL)
        FOR UPDATE OF d NOWAIT`, [appId, userId])
      const state = rows[0]
      let error
      if (state?.created && sessionExists && !await sessionExists(state.sessionId)) {
        const { rows: [replacement] } = await client.query(`
          UPDATE light_app_development
          SET session_id=gen_random_uuid(),request_id=gen_random_uuid(),created=false,seeded=false
          WHERE app_id=$1 AND user_id=$2
          RETURNING session_id AS "sessionId",request_id AS "requestId",created,seeded`, [appId, userId])
        Object.assign(state, replacement)
      }
      if (state && !state.seeded) {
        try {
          await run(state, async () => {
            await client.query('UPDATE light_app_development SET created=true WHERE app_id=$1 AND user_id=$2', [appId,userId])
          })
          await client.query('UPDATE light_app_development SET seeded=true WHERE app_id=$1 AND user_id=$2', [appId,userId])
        } catch (failure) { error = failure }
      }
      await client.query('COMMIT')
      if (error) throw error
      return state?.sessionId
    } catch (error) {
      await client.query('ROLLBACK')
      if (error.code === '55P03') throw Object.assign(new Error('开发会话正在准备，请稍后再试'), { status: 409 })
      throw error
    } finally {
      client.release()
    }
  }

  async startCall({ app, user, operation, target }) {
    return (await this.pool.query(`
      INSERT INTO light_app_calls(app_id,actor_id,version,operation,target,status)
      SELECT id,$2,$3,$4,$5,'running' FROM light_apps WHERE id=$1 AND deleted_at IS NULL
      FOR SHARE RETURNING id`,
    [app.id, user?.id ?? null, app.active_version, operation, JSON.stringify(target)])).rows[0]?.id
  }

  async finishCall(id, status) {
    await this.pool.query('UPDATE light_app_calls SET status=$2 WHERE id=$1', [id, status])
  }

  async apiRun(appId, runId, token) {
    return (await this.pool.query(`
      SELECT c.actor_id AS "actorId",c.version,c.operation,c.target,r.status,r.output
      FROM light_app_calls c JOIN api_runs r ON r.id=c.api_run_id
      WHERE c.app_id=$1 AND c.api_run_id=$2 AND c.lookup_hash=$3`,
    [appId,runId,appRunTokenHash(token)])).rows[0]
  }

  async calls(id) {
    return (await this.pool.query(`
      SELECT c.version,c.operation,c.target,
        CASE WHEN r.id IS NULL THEN c.status
          WHEN r.status IN ('queued','starting','running') THEN 'running'
          WHEN r.status='succeeded' THEN 'succeeded' ELSE 'failed' END AS status,c.created_at AS "createdAt",
        COALESCE(u.display_name,'匿名访问') AS actor,u.username
      FROM light_app_calls c LEFT JOIN users u ON u.id=c.actor_id LEFT JOIN api_runs r ON r.id=c.api_run_id
      WHERE c.app_id=$1 ORDER BY c.created_at DESC LIMIT 50`, [id])).rows
  }
}
