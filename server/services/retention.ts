/**
 * Storage limitation (Privacy Policy 4.1: account and profile data are kept "while the account is
 * active, plus 3 years after ... last use"). A learner account unused for RETENTION_INACTIVE_MONTHS
 * (36 by default; 0 turns this off) is erased like a deletion request, except that certificates still
 * inside their validity period stay verifiable (4.1: "as long as the Certificate is valid").
 *
 * "Use" is the latest of: account creation, password sign-in, session refresh (the app does this
 * every time it opens), lesson progress and quiz attempts. Seven days before, the learner gets a push
 * notification ("open the app to keep your account"); opening the app is enough to keep it.
 * Staff accounts are never erased here: the Super Admin manages them.
 */
import { and, eq, lte, sql } from "drizzle-orm";
import { auditLogs, certificates } from "@shared/schema";
import { config } from "../config";
import { db } from "../db";
import { logger } from "../logger";
import { eraseAccount } from "./accounts";
import { auditEvent } from "./audit";
import { notifyUser } from "./notification";

const BATCH = 200;
const WARNING_DAYS = 7;

/** Learners whose last use is older than `months` (plus `graceDays` subtracted from the cut-off, for the warning). */
async function inactiveLearnerIds(months: number, graceDays = 0, limit = BATCH): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`
    SELECT u.id FROM users u
    WHERE u.role = 'worker' AND u.deleted_at IS NULL
      AND GREATEST(
            u.created_at,
            u.last_login_at,
            (SELECT max(coalesce(rt.last_used_at, rt.created_at)) FROM refresh_tokens rt WHERE rt.user_id = u.id),
            (SELECT max(lp.updated_at) FROM lesson_progress lp WHERE lp.user_id = u.id),
            (SELECT max(qa.attempted_at) FROM quiz_attempts qa WHERE qa.user_id = u.id)
          ) < now() - make_interval(months => ${months}) + make_interval(days => ${graceDays})
    ORDER BY u.created_at
    LIMIT ${limit}`);
  return rows.rows.map((r) => r.id);
}

/** Push warnings, at most one per learner per 30 days (the audit log is the record). */
async function warnSoonInactive(months: number): Promise<number> {
  const ids = await inactiveLearnerIds(months, WARNING_DAYS);
  let warned = 0;
  for (const id of ids) {
    const [recent] = await db
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(and(eq(auditLogs.targetId, id), eq(auditLogs.action, "account.inactivity_warning"), sql`${auditLogs.createdAt} > now() - interval '30 days'`))
      .limit(1);
    if (recent) continue;
    await notifyUser(id, {
      title: "Your FastSewa account / आपका FastSewa खाता",
      body: `Not used for ${months} months: it will be deleted in ${WARNING_DAYS} days. Open the app to keep it. / ${WARNING_DAYS} दिन में खाता डिलीट होगा; रखने के लिए ऐप खोलें।`,
      data: { type: "inactivity_warning" },
    });
    await auditEvent({ action: "account.inactivity_warning", target: { type: "user", id }, metadata: { months } });
    warned += 1;
  }
  return warned;
}

/** One pass: warn, then erase. Returns what it did (for the housekeeping log). */
export async function runRetention(months = config.retention.inactiveLearnerMonths): Promise<{ warned: number; erased: number }> {
  if (months <= 0) return { warned: 0, erased: 0 };
  const warned = await warnSoonInactive(months);
  let erased = 0;
  for (const id of await inactiveLearnerIds(months)) {
    try {
      await db.transaction(async (tx) => {
        // Certificates past their validity go; valid ones stay verifiable.
        await tx.delete(certificates).where(and(eq(certificates.userId, id), lte(certificates.validUntil, sql`now()`)));
        const { certificatesKept } = await eraseAccount(id, tx, { keepCertificates: true });
        await auditEvent({ action: "account.erased_inactive", target: { type: "user", id }, metadata: { months, certificatesKept } }, tx);
      });
      erased += 1;
    } catch (error) {
      logger.warn({ err: error, userId: id }, "could not erase an inactive account (will retry)");
    }
  }
  return { warned, erased };
}
