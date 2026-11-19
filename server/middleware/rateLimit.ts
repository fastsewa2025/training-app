/**
 * Rate limiting.
 *
 * Keys matter more than numbers here. Construction crews often share one
 * site Wi-Fi or mobile-carrier NAT address, so limiting everything per IP
 * would lock a whole crew out at once. Instead:
 *   - signed-in traffic is limited per *user*;
 *   - login attempts are limited per *username* (and, more loosely, per IP),
 *     counting only failures, so typos never lock out a legitimate user while
 *     a password-guessing run is stopped;
 *   - only anonymous endpoints fall back to the client IP (IPv6 addresses are
 *     grouped by /56 so one machine cannot rotate through its whole prefix).
 *
 * Counters live in Redis when REDIS_URL is set (shared by all instances) and
 * in memory otherwise; a Redis outage degrades to memory instead of failing.
 */
import { createHash } from "node:crypto";
import type { Request, RequestHandler } from "express";
import { verifyStepToken } from "../auth/tokens";
import { MemoryStore, ipKeyGenerator, rateLimit, type ClientRateLimitInfo, type Logger as LibraryLogger, type Options, type Store } from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { normalizeEmail, normalizeUsername } from "@shared/validation";
import { config } from "../config";
import { rateLimited } from "../errors";
import { logger } from "../logger";
import { getRedis } from "../redis";

type RedisReply = boolean | number | string | (boolean | number | string)[];

export class ResilientStore implements Store {
  localKeys = false;
  /**
   * express-rate-limit's double-count check tells shared stores apart by class name plus this prefix.
   * Without it, two limiters that both count the same address in one request (sign-in: the anonymous
   * budget and the failed-sign-in budget) looked like one counter incremented twice, and every start
   * logged a false ERR_ERL_DOUBLE_COUNT. The counters were always separate; the prefix makes that visible.
   */
  readonly prefix: string;
  private readonly memory = new MemoryStore();
  private redisStore: RedisStore | null = null;
  private redisUsable = false;

  constructor(private readonly limiterName: string) {
    this.prefix = `rl:${limiterName}:`;
  }

  init(options: Options): void {
    this.memory.init(options);

    const redis = getRedis();
    if (!redis) return;
    this.redisStore = new RedisStore({
      prefix: this.prefix,
      sendCommand: (...args: string[]) => redis.call(args[0], ...args.slice(1)) as Promise<RedisReply>,
    });

    const activate = () => {
      // Loads the Lua scripts; (re)runs whenever the connection (re)becomes ready.
      this.redisStore!
        .init(options)
        .then(() => {
          this.redisUsable = true;
        })
        .catch((error: unknown) => {
          this.redisUsable = false;
          logger.warn({ err: error, limiter: this.limiterName }, "rate-limit redis init failed; using memory");
        });
    };
    if (redis.status === "ready") activate();
    redis.on("ready", activate);
    redis.on("end", () => {
      this.redisUsable = false;
    });
    redis.on("close", () => {
      this.redisUsable = false;
    });
  }

  private async viaRedis<T>(fn: (store: RedisStore) => Promise<T>): Promise<T | undefined> {
    if (!this.redisUsable || !this.redisStore) return undefined;
    try {
      return await fn(this.redisStore);
    } catch (error) {
      this.redisUsable = false; // re-armed on the next 'ready'
      logger.warn({ err: error, limiter: this.limiterName }, "rate-limit redis call failed; using memory");
      return undefined;
    }
  }

  async increment(key: string) {
    return (await this.viaRedis((s) => s.increment(key))) ?? this.memory.increment(key);
  }

  async decrement(key: string): Promise<void> {
    const done = await this.viaRedis(async (s) => {
      await s.decrement(key);
      return true;
    });
    if (!done) this.memory.decrement(key);
  }

  async resetKey(key: string): Promise<void> {
    const done = await this.viaRedis(async (s) => {
      await s.resetKey(key);
      return true;
    });
    if (!done) this.memory.resetKey(key);
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    return (await this.viaRedis((s) => s.get(key))) ?? this.memory.get(key);
  }

  shutdown(): void {
    this.memory.shutdown();
  }
}

// ─── key generators ─────────────────────────────────────────────────────────
const sha = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 24);

export const ipKey = (req: Request) => `ip:${ipKeyGenerator(req.ip ?? "unknown")}`;
export const userOrIpKey = (req: Request) => (req.user ? `u:${req.user.id}` : ipKey(req));

function bodyString(req: Request, field: string): string {
  const v = (req.body as Record<string, unknown> | undefined)?.[field];
  return typeof v === "string" ? v : "";
}

export const usernameKey = (req: Request) => `un:${sha(normalizeUsername(bodyString(req, "username")))}`;
export const emailKey = (req: Request) => `em:${sha(normalizeEmail(bodyString(req, "email")))}`;
/**
 * The account a two-step sign-in challenge belongs to. Only a challenge that verifies counts against its
 * account: a forged one (any user id) must not lock somebody else out, so it falls back to the address.
 */
export const challengeKey = (req: Request) => {
  const claims = verifyStepToken(bodyString(req, "challengeToken"), "mfa");
  return claims ? `mfa:${claims.sub}` : ipKey(req);
};
/** One certificate's signed download link (only used after the signature has been checked, so the key space is bounded). */
export const certificateKey = (req: Request) => {
  const id = req.params?.id;
  return `cert:${typeof id === "string" ? id : "?"}`;
};

/**
 * Runs a limiter (or any middleware) from inside a handler, for routes that only know which
 * budget applies once they have looked at the request (signed link or bearer token).
 */
export function applyLimiter(limiter: RequestHandler, req: Request, res: Parameters<RequestHandler>[1]): Promise<void> {
  return new Promise((resolve, reject) => {
    void Promise.resolve(limiter(req, res, (error?: unknown) => (error ? reject(error) : resolve()))).catch(reject);
  });
}

// ─── factory ────────────────────────────────────────────────────────────────
interface LimiterOptions {
  name: string;
  windowMs: number;
  limit: number;
  key: (req: Request) => string;
  /** Count only responses with status >= 400 (used for login). */
  failuresOnly?: boolean;
  message?: string;
}

const passthrough: RequestHandler = (_req, _res, next) => next();

/** The library's own diagnostics as JSON log lines; by default it writes a bare stack trace to stderr. */
const libraryLogger = (limiter: string): LibraryLogger => ({
  warn: (error, message) => logger.warn({ err: error, limiter }, message ?? "rate limiter warning"),
  error: (error, message) => logger.error({ err: error, limiter }, message ?? "rate limiter configuration problem"),
});

export function createLimiter(opts: LimiterOptions): RequestHandler {
  if (!config.rateLimitEnabled) return passthrough;
  return rateLimit({
    windowMs: opts.windowMs,
    limit: opts.limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skipSuccessfulRequests: opts.failuresOnly ?? false,
    keyGenerator: opts.key,
    store: new ResilientStore(opts.name),
    logger: libraryLogger(opts.name),
    // express-rate-limit's own proxy/IPv6 diagnostics are valuable in production; noisy in tests.
    validate: config.isTest ? false : undefined,
    handler: (req, _res, next) => {
      const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
      const seconds = resetTime ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000)) : Math.ceil(opts.windowMs / 1000);
      next(rateLimited(seconds, opts.message));
    },
  });
}

const MIN = 60_000;
const HOUR = 60 * MIN;

/**
 * The limits. Tuned for a shared-Wi-Fi workforce (see header comment); every
 * one of them is generous for a human and tiny for a script. The per-address
 * ceilings that a whole site shares come from the configuration
 * (RATE_LIMIT_* in .env.example), so a big site can raise them without a release.
 */
export function buildLimiters() {
  const shared = config.rateLimits;
  return {
    /** Anonymous traffic overall, per IP (a whole site's phones opening the app at shift start). */
    anonymous: createLimiter({ name: "anon", windowMs: MIN, limit: shared.anonymousPerMinute, key: ipKey }),
    /** Signed-in traffic overall, per user (video progress saves every ~10 s ≈ 6/min). */
    authenticated: createLimiter({ name: "user", windowMs: MIN, limit: 300, key: userOrIpKey }),

    loginByUser: createLimiter({ name: "login-user", windowMs: 15 * MIN, limit: 8, key: usernameKey, failuresOnly: true }),
    loginByIp: createLimiter({ name: "login-ip", windowMs: 15 * MIN, limit: shared.loginFailuresPer15Min, key: ipKey, failuresOnly: true }),
    /** A crew registers together after the trainer's briefing, all behind the site's one address. */
    register: createLimiter({ name: "register", windowMs: HOUR, limit: shared.registerPerHour, key: ipKey }),
    /**
     * Every phone refreshes its access token about every 15 minutes. Refresh tokens are 256 random bits
     * (nothing to guess), so this per-address budget only has to stop a flood, and must fit a whole site.
     */
    refresh: createLimiter({ name: "refresh", windowMs: 15 * MIN, limit: shared.refreshPer15Min, key: ipKey }),
    forgotByEmail: createLimiter({ name: "forgot-email", windowMs: HOUR, limit: 3, key: emailKey }),
    forgotByIp: createLimiter({ name: "forgot-ip", windowMs: HOUR, limit: 15, key: ipKey }),
    resetByIp: createLimiter({ name: "reset-ip", windowMs: 15 * MIN, limit: 20, key: ipKey }),
    sensitiveAccount: createLimiter({ name: "account", windowMs: 15 * MIN, limit: 10, key: userOrIpKey }),

    quizSubmit: createLimiter({ name: "quiz", windowMs: 10 * MIN, limit: 30, key: userOrIpKey }),
    /** PDF renders and download links, per signed-in person (applied after authentication). */
    certificate: createLimiter({ name: "cert", windowMs: 10 * MIN, limit: 30, key: userOrIpKey }),
    /** Downloads through one certificate's signed link. */
    certificateLink: createLimiter({ name: "cert-link", windowMs: 10 * MIN, limit: 30, key: certificateKey }),
    /** Coarse CPU guard for PDF rendering from one address: a whole crew downloading at the end of a course fits easily. */
    certificatePdfByIp: createLimiter({ name: "cert-ip", windowMs: 10 * MIN, limit: 1000, key: ipKey }),
    publicVerify: createLimiter({ name: "verify", windowMs: MIN, limit: 60, key: ipKey }),
    adminWrite: createLimiter({ name: "admin-write", windowMs: MIN, limit: 120, key: userOrIpKey }),
    mediaSign: createLimiter({ name: "media", windowMs: 10 * MIN, limit: 60, key: userOrIpKey }),
    broadcast: createLimiter({ name: "broadcast", windowMs: HOUR, limit: 10, key: userOrIpKey }),

    /** SMS codes asked for from one address (a crew registering at a briefing shares it). Per-number limits are in services/otp.ts. */
    otpRequest: createLimiter({ name: "otp-ip", windowMs: HOUR, limit: shared.otpPerHour, key: ipKey }),
    /** Code entries from one address; each code also allows only 5 tries. */
    otpVerify: createLimiter({ name: "otp-verify", windowMs: 15 * MIN, limit: Math.max(100, shared.otpPerHour), key: ipKey, failuresOnly: true }),
    /** Wrong authenticator codes for one staff account: 5 per 15 minutes (with ±1 step, a guess has 3 in a million chances). */
    twoFactor: createLimiter({ name: "2fa", windowMs: 15 * MIN, limit: 5, key: challengeKey, failuresOnly: true }),
  };
}

export type Limiters = ReturnType<typeof buildLimiters>;
