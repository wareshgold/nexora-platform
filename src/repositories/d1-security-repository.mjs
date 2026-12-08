/**
 * D1 repository for webhook update claims and per-recipient delivery leases.
 * Requires db binding with D1 prepare/bind/run semantics.
 */
export class D1SecurityRepository {
  constructor(db, options = {}) {
    if (!db || typeof db.prepare !== "function") throw new TypeError("D1 database binding required");
    this.db = db;
    this.now = options.now ?? (() => new Date().toISOString());
    this.newToken = options.newToken ?? (() => crypto.randomUUID());
    this.leaseMs = options.leaseMs ?? 120_000;
    this.retryDelayMs = options.retryDelayMs ?? 300_000;
    this.maxDeliveryAttempts = options.maxDeliveryAttempts ?? 5;
    if (!Number.isSafeInteger(this.leaseMs) || this.leaseMs < 1_000) {
      throw new TypeError("leaseMs must be at least 1000");
    }
    if (!Number.isSafeInteger(this.retryDelayMs) || this.retryDelayMs < 1_000) {
      throw new TypeError("retryDelayMs must be at least 1000");
    }
    if (!Number.isSafeInteger(this.maxDeliveryAttempts) || this.maxDeliveryAttempts < 1) {
      throw new TypeError("maxDeliveryAttempts must be positive");
    }
  }

  leaseExpiry(now) {
    return new Date(Date.parse(now) + this.leaseMs).toISOString();
  }

  async run(sql, ...values) {
    return this.db.prepare(sql).bind(...values).run();
  }

  async consumeAdminLoginAttempt(keyHash, options = {}) {
    if (!/^[a-f0-9]{64}$/.test(keyHash ?? "")) throw new TypeError("invalid_rate_limit_key");
    const windowSeconds = options.windowSeconds ?? 900;
    const maxAttempts = options.maxAttempts ?? 5;
    const blockSeconds = options.blockSeconds ?? 900;
    for (const [name, value] of Object.entries({ windowSeconds, maxAttempts, blockSeconds })) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 86_400) {
        throw new TypeError("invalid_rate_limit_" + name);
      }
    }
    const now = this.now();
    const nowMs = Date.parse(now);
    if (!Number.isFinite(nowMs)) throw new TypeError("invalid_rate_limit_clock");
    const windowCutoff = new Date(nowMs - windowSeconds * 1000).toISOString();
    const blockUntil = new Date(nowMs + blockSeconds * 1000).toISOString();
    const row = await this.db.prepare(
      `INSERT INTO admin_login_rate_limits
        (key_hash,window_started_at,attempts,blocked_until,updated_at)
       VALUES (?,?,1,NULL,?)
       ON CONFLICT(key_hash) DO UPDATE SET
         attempts = CASE
           WHEN admin_login_rate_limits.window_started_at <= ? THEN 1
           WHEN admin_login_rate_limits.blocked_until IS NOT NULL
             AND admin_login_rate_limits.blocked_until > ? THEN admin_login_rate_limits.attempts
           ELSE admin_login_rate_limits.attempts + 1
         END,
         window_started_at = CASE
           WHEN admin_login_rate_limits.window_started_at <= ? THEN excluded.window_started_at
           ELSE admin_login_rate_limits.window_started_at
         END,
         blocked_until = CASE
           WHEN admin_login_rate_limits.window_started_at <= ? THEN NULL
           WHEN admin_login_rate_limits.blocked_until IS NOT NULL
             AND admin_login_rate_limits.blocked_until > ? THEN admin_login_rate_limits.blocked_until
           WHEN admin_login_rate_limits.attempts >= ? THEN ?
           ELSE NULL
         END,
         updated_at = excluded.updated_at
       RETURNING attempts,blocked_until,window_started_at`,
    ).bind(
      keyHash, now, now, windowCutoff, now, windowCutoff, windowCutoff, now,
      maxAttempts, blockUntil,
    ).first();
    if (!row) throw new Error("rate_limit_result_missing");
    const blockedUntilMs = row.blocked_until ? Date.parse(row.blocked_until) : 0;
    const allowed = !(blockedUntilMs > nowMs);
    return {
      allowed,
      attempts: row.attempts,
      retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((blockedUntilMs - nowMs) / 1000)),
      blockedUntil: row.blocked_until ?? null,
    };
  }

  async writeAuditEvent(event) {
    const allowedActions = new Map([
      ["admin.login", "admin_auth"],
      ["admin.login_denied", "admin_auth"],
      ["admin.logout", "admin_auth"],
      ["admin.authorization_denied", "admin_api"],
      ["reporting.mt5_history_ingest", "reporting"],
      ["reporting.runner_lifecycle_event_ingest", "reporting"],
      ["reporting.runner_lifecycle_event_read", "reporting"],
    ]);
    if (!event || allowedActions.get(event.action) !== event.resourceType
      || !["success", "denied", "failure"].includes(event.outcome)
      || typeof event.correlationId !== "string" || event.correlationId.length < 16
      || event.correlationId.length > 128
      || (event.actorPrincipalId != null
        && (typeof event.actorPrincipalId !== "string" || event.actorPrincipalId.length === 0))) {
      throw new TypeError("invalid_audit_event");
    }
    const metadata = event.metadata ?? {};
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)
      || Object.keys(metadata).some((key) => key !== "reason")
      || (metadata.reason != null
        && (typeof metadata.reason !== "string" || !/^[a-z0-9_]{1,64}$/.test(metadata.reason)))) {
      throw new TypeError("invalid_audit_metadata");
    }
    const metadataJson = JSON.stringify(metadata);
    if (metadataJson.length > 256) throw new TypeError("audit_metadata_too_large");
    await this.run(
      `INSERT INTO audit_events
        (id,actor_principal_id,action,resource_type,resource_id,outcome,correlation_id,metadata_json,created_at)
       VALUES (?,?,?,?,NULL,?,?,?,?)`,
      crypto.randomUUID(), event.actorPrincipalId ?? null, event.action,
      event.resourceType, event.outcome, event.correlationId, metadataJson, this.now(),
    );
  }

  async findActiveAdminByEmail(email) {
    if (typeof email !== "string" || email.trim().length === 0) return null;
    const identity = await this.db.prepare(
      `SELECT a.principal_id
       FROM admin_access_identities a
       JOIN principals p ON p.id = a.principal_id
       WHERE a.email = ? COLLATE NOCASE
         AND a.status = 'active'
         AND p.status = 'active'
       LIMIT 1`,
    ).bind(email.trim()).first();
    if (!identity) return null;
    const roleResult = await this.db.prepare(
      `SELECT role FROM role_assignments
       WHERE principal_id = ? AND revoked_at IS NULL
         AND role IN ('owner','operations_admin','support_agent','billing_admin')
       ORDER BY role`,
    ).bind(identity.principal_id).all();
    const roles = (roleResult?.results ?? []).map((row) => row.role);
    if (roles.length === 0) return null;
    return { principalId: identity.principal_id, roles };
  }

  async createSession(session) {
    if (!session || !/^[a-f0-9]{64}$/.test(session.sessionIdHash ?? "")
      || !/^[a-f0-9]{64}$/.test(session.csrfTokenHash ?? "")
      || typeof session.principalId !== "string" || session.principalId.length === 0) {
      throw new TypeError("invalid_session_record");
    }
    const now = this.now();
    const expiry = Date.parse(session.expiresAt);
    if (!Number.isFinite(expiry) || expiry <= Date.parse(now)) throw new TypeError("invalid_session_expiry");
    await this.run(
      `INSERT INTO sessions
        (session_id_hash,principal_id,csrf_token_hash,auth_level,created_at,last_seen_at,expires_at)
       VALUES (?,?,?,'standard',?,?,?)`,
      session.sessionIdHash, session.principalId, session.csrfTokenHash,
      now, now, new Date(expiry).toISOString(),
    );
  }

  async findActiveSession(sessionIdHash) {
    const now = this.now();
    return this.db.prepare(
      `SELECT session_id_hash,principal_id,csrf_token_hash,auth_level,expires_at
       FROM sessions
       WHERE session_id_hash=? AND revoked_at IS NULL AND expires_at > ?`,
    ).bind(sessionIdHash, now).first();
  }

  async revokeSession(sessionIdHash) {
    const result = await this.run(
      `UPDATE sessions SET revoked_at=?, auth_level='standard'
       WHERE session_id_hash=? AND revoked_at IS NULL`,
      this.now(), sessionIdHash,
    );
    return result.meta?.changes === 1;
  }

  async claimUpdate(updateId) {
    const now = this.now();
    const token = this.newToken();
    const expires = this.leaseExpiry(now);
    const result = await this.run(
      `INSERT INTO telegram_updates
        (update_id,status,attempts,lease_token,lease_expires_at,received_at,updated_at)
       VALUES (?,'processing',1,?,?,?,?)
       ON CONFLICT(update_id) DO UPDATE SET
         status='processing',
         attempts=telegram_updates.attempts+1,
         lease_token=excluded.lease_token,
         lease_expires_at=excluded.lease_expires_at,
         next_retry_at=NULL,
         error_code=NULL,
         updated_at=excluded.updated_at
       WHERE
         (telegram_updates.status='failed_retryable'
           AND (telegram_updates.next_retry_at IS NULL OR telegram_updates.next_retry_at <= excluded.updated_at))
         OR (telegram_updates.status='processing'
           AND telegram_updates.lease_expires_at <= excluded.updated_at)`,
      updateId, token, expires, now, now,
    );
    return result.meta?.changes === 1 ? token : null;
  }

  async markProcessed(updateId, leaseToken) {
    if (!leaseToken) throw new Error("webhook_lease_token_required");
    const now = this.now();
    const result = await this.run(
      `UPDATE telegram_updates
       SET status='processed', lease_token=NULL, lease_expires_at=NULL,
           next_retry_at=NULL, processed_at=?, updated_at=?
       WHERE update_id=? AND status='processing' AND lease_token=?`,
      now, now, updateId, leaseToken,
    );
    if (result.meta?.changes !== 1) throw new Error("webhook_lease_lost");
  }

  async markFailed(updateId, code, leaseToken) {
    if (!leaseToken) throw new Error("webhook_lease_token_required");
    const now = this.now();
    const result = await this.run(
      `UPDATE telegram_updates
       SET status='failed_retryable', lease_token=NULL, lease_expires_at=NULL,
           next_retry_at=?, error_code=?, updated_at=?
       WHERE update_id=? AND status='processing' AND lease_token=?`,
      now, code, now, updateId, leaseToken,
    );
    if (result.meta?.changes !== 1) throw new Error("webhook_lease_lost");
  }

  async claimDelivery(noticeId, recipientPrincipalId, recipientTelegramId) {
    const now = this.now();
    const token = this.newToken();
    const expires = this.leaseExpiry(now);
    const result = await this.run(
      `INSERT INTO notice_deliveries
        (id,notice_id,recipient_principal_id,recipient_telegram_id,status,attempts,
         lease_token,lease_expires_at,created_at,updated_at)
       VALUES (?,?,?,?,'processing',1,?,?,?,?)
       ON CONFLICT(notice_id,recipient_principal_id) DO UPDATE SET
         status='processing',
         attempts=notice_deliveries.attempts+1,
         lease_token=excluded.lease_token,
         lease_expires_at=excluded.lease_expires_at,
         next_retry_at=NULL,
         error_code=NULL,
         updated_at=excluded.updated_at
       WHERE
         (notice_deliveries.status='failed_retryable'
           AND notice_deliveries.attempts < ${this.maxDeliveryAttempts}
           AND (notice_deliveries.next_retry_at IS NULL OR notice_deliveries.next_retry_at <= excluded.updated_at))
         OR (notice_deliveries.status='processing'
           AND notice_deliveries.lease_expires_at <= excluded.updated_at)`,
      token, noticeId, recipientPrincipalId, recipientTelegramId,
      token, expires, now, now,
    );
    return result.meta?.changes === 1 ? token : null;
  }

  async markDeliverySent(noticeId, recipientPrincipalId, leaseToken, metadata = {}) {
    if (!leaseToken) throw new Error("delivery_lease_token_required");
    const now = this.now();
    const result = await this.run(
      `UPDATE notice_deliveries
       SET status='sent', lease_token=NULL, lease_expires_at=NULL, next_retry_at=NULL,
           provider_message_id=?, error_code=NULL, sent_at=?, updated_at=?
       WHERE notice_id=? AND recipient_principal_id=? AND status='processing' AND lease_token=?`,
      metadata.messageId == null ? null : String(metadata.messageId),
      now, now, noticeId, recipientPrincipalId, leaseToken,
    );
    if (result.meta?.changes !== 1) throw new Error("delivery_lease_lost");
  }

  async markDeliveryFailed(noticeId, recipientPrincipalId, leaseToken, code) {
    if (!leaseToken) throw new Error("delivery_lease_token_required");
    const now = this.now();
    const retryAt = new Date(Date.parse(now) + this.retryDelayMs).toISOString();
    const result = await this.run(
      `UPDATE notice_deliveries
       SET status=CASE WHEN attempts >= ? THEN 'failed_terminal' ELSE 'failed_retryable' END,
           lease_token=NULL, lease_expires_at=NULL,
           next_retry_at=CASE WHEN attempts >= ? THEN NULL ELSE ? END,
           error_code=?, updated_at=?
       WHERE notice_id=? AND recipient_principal_id=? AND status='processing' AND lease_token=?`,
      this.maxDeliveryAttempts, this.maxDeliveryAttempts, retryAt, code, now,
      noticeId, recipientPrincipalId, leaseToken,
    );
    if (result.meta?.changes !== 1) throw new Error("delivery_lease_lost");
  }

  async markNoticeSummary(noticeId) {
    await this.run(
      `UPDATE scheduled_notices
       SET status = CASE
         WHEN (SELECT COUNT(*) FROM notice_deliveries WHERE notice_id=?) = 0 THEN status
         WHEN (SELECT COUNT(*) FROM notice_deliveries WHERE notice_id=? AND status='sent')
            = (SELECT COUNT(*) FROM notice_deliveries WHERE notice_id=?) THEN 'sent'
         WHEN (SELECT COUNT(*) FROM notice_deliveries WHERE notice_id=? AND status='sent') > 0 THEN 'partial'
         WHEN (SELECT COUNT(*) FROM notice_deliveries WHERE notice_id=? AND status='failed_terminal')
            = (SELECT COUNT(*) FROM notice_deliveries WHERE notice_id=?) THEN 'failed'
         ELSE 'processing'
       END, updated_at=?
       WHERE id=?`,
      noticeId, noticeId, noticeId, noticeId, noticeId, noticeId, this.now(), noticeId,
    );
  }
}
