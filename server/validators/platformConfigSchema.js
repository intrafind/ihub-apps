// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { z } from 'zod';
import { LANGUAGE_CODE_PATTERN } from '../../shared/validationPatterns.js';
import { usageLimitBucketSchema, zHttpUrl } from './common.js';
import { runsConfigSchema } from './runLimitsSchema.js';
import { PLAN_LIMIT_CEILINGS } from '../services/workflow/v2/planLimitValues.js';
import {
  KNOWLEDGE_MODES,
  MAX_EXTRACTION_MEMORY_MB,
  MAX_EXTRACTION_TIMEOUT_MS,
  MIN_EXTRACTION_MEMORY_MB,
  MIN_EXTRACTION_TIMEOUT_MS,
  MAX_CACHE_HEAP_SHARE,
  MAX_CRAWL_PAGES_CEILING,
  MAX_FILES_CEILING,
  MAX_INDEX_CACHE_ENTRIES,
  MAX_SEARCH_THREADS,
  MIN_CACHE_HEAP_SHARE
} from '../services/projects/projectConstants.js';
import {
  DEFAULT_FETCH_CONCURRENCY,
  DEFAULT_REFRESH_IDLE_DAYS,
  DEFAULT_REFRESH_MODE,
  DEFAULT_REFRESH_TTL_SECONDS,
  DEFAULT_REFRESH_WAIT_SECONDS,
  MAX_FETCH_CONCURRENCY,
  MAX_REFRESH_WAIT_SECONDS,
  zRefreshMode,
  zRefreshTtl
} from '../services/projects/refreshTtl.js';
import { APPROVAL_MODES } from '../../shared/toolApproval.js';
import {
  TOOL_HOOK_EVENTS,
  TOOL_HOOK_FAIL_MODES,
  toolHooksProblem,
  toolRulesProblem
} from '../../shared/toolRules.js';
import { UNVERIFIED_LINK_MODES } from '../../shared/sources/answerLinks.js';
import {
  VOICE_LISTENING_STYLES,
  VOICE_THINKING_LEVELS,
  VOICE_END_OF_TURN_SILENCE_RANGE_MS,
  VOICE_MAX_SESSION_RANGE_MINUTES,
  VOICE_INSTRUCTION_MAX_CHARS
} from '../../shared/voiceMode.js';

const jwtProviderSchema = z.object({
  name: z.string(),
  header: z.string().prefault('Authorization'),
  issuer: z.string().url(),
  audience: z.string(),
  jwkUrl: z.string().url()
});

const oidcProviderSchema = z.object({
  name: z.string(),
  displayName: z.string(),
  clientId: z.string(),
  clientSecret: z.string(),
  authorizationURL: z.string().url(),
  tokenURL: z.string().url(),
  userInfoURL: z.string().url(),
  // RP-Initiated Logout (https://openid.net/specs/openid-connect-rpinitiated-1_0.html).
  // Optional: when set, /api/auth/logout also ends the session at the provider
  // instead of only clearing iHub's own auth cookie. This is the provider's
  // `end_session_endpoint`; the field name matches the one already documented
  // in docs/ADFS-AUTHENTICATION-GUIDE.md.
  logoutURL: z.string().url().optional(),
  // Optional override for the `post_logout_redirect_uri` sent with the logout
  // request. Defaults to `<public base URL>/?logout=true`. Set this when the
  // provider matches post-logout URIs exactly and rejects the default (query
  // string, a hostname other than the request's, ...); it must be a URL the
  // client will accept, and iHub needs `?logout=true` on it to suppress
  // autoRedirect - see routes/auth.js.
  postLogoutRedirectURL: z.string().url().optional(),
  scope: z.array(z.string()).prefault(['openid', 'profile', 'email']),
  callbackURL: z.string().url().optional(),
  groupsAttribute: z.string().prefault('groups'),
  defaultGroups: z.array(z.string()).prefault([]),
  pkce: z.boolean().prefault(true),
  enabled: z.boolean().prefault(true),
  autoRedirect: z.boolean().optional()
});

const rateLimitConfigSchema = z.object({
  windowMs: z
    .number()
    .min(1000)
    .prefault(15 * 60 * 1000), // 15 minutes default
  limit: z.number().min(1).prefault(100), // 100 requests default
  message: z.string().optional(),
  standardHeaders: z.boolean().prefault(true),
  legacyHeaders: z.boolean().prefault(false),
  skipSuccessfulRequests: z.boolean().prefault(false),
  skipFailedRequests: z.boolean().prefault(false),
  // General limiters (publicApi, adminApi, inferenceApi): count a signed-in
  // request per user or every request per IP address.
  keyBy: z.enum(['user', 'ip']).optional(),
  // With keyBy "user": the limit of an anonymous request, per IP address.
  anonymousLimit: z.number().int().min(1).optional(),
  // authApi: `limit` counts per IP and username; this caps one IP address.
  perIpLimit: z.number().int().min(1).optional()
});

/**
 * Which LDAP attribute an iHub user field is read from. A single attribute name
 * or an ordered list — the first attribute the directory returns a value for
 * wins. Unset means the directory preset decides.
 */
const ldapAttributeMappingSchema = z.object({
  id: z.union([z.string(), z.array(z.string())]).optional(),
  name: z.union([z.string(), z.array(z.string())]).optional(),
  email: z.union([z.string(), z.array(z.string())]).optional()
});

/**
 * An LDAP provider. Only `name`, `url` and `baseDn` are really needed: the
 * search bases, the user DN template, the group object class and the attribute
 * mapping are derived from `baseDn` and `preset` (see
 * `server/utils/ldapProviderConfig.js`). Every derived field below can still be
 * set explicitly, and an explicit value always wins.
 */
/** Lock a sign-in name after repeated failures (`localAuth.lockout`, `ldapAuth.lockout`). */
const lockoutSchema = z
  .object({
    enabled: z.boolean().prefault(true),
    maxAttempts: z.number().int().min(1).prefault(5),
    durationMinutes: z.number().int().min(1).prefault(15)
  })
  .prefault({});

const ldapProviderSchema = z.object({
  name: z.string(),
  displayName: z.string().optional().describe('Name shown on the login page. Defaults to `name`.'),
  url: z.string().describe('ldaps://host:636, or ldap://host:389 together with `starttls`'),
  starttls: z
    .boolean()
    .optional()
    .describe(
      'Upgrade an ldap:// connection to TLS (StartTLS) before binding, so no password crosses the network in plain text. Ignored for ldaps://, which is encrypted from the start.'
    ),
  preset: z
    .enum(['openldap', 'activeDirectory'])
    .optional()
    .describe(
      'Directory flavour. Supplies the attribute defaults that differ between products (uid vs sAMAccountName, groupOfNames vs group). Defaults to "openldap".'
    ),
  baseDn: z
    .string()
    .optional()
    .describe(
      'Root DN of the directory, e.g. dc=example,dc=org. Used as the default user and group search base.'
    ),
  adminDn: z.string().optional().describe('DN of the bind (service) account, if one is needed.'),
  adminPasswordRef: z
    .string()
    .optional()
    .describe('Id of the credential profile holding the bind password.'),
  userSearchBase: z.string().optional().describe('Defaults to `baseDn`.'),
  usernameAttribute: z
    .string()
    .optional()
    .describe('Defaults to the preset (uid / sAMAccountName).'),
  userDn: z
    .string()
    .optional()
    .describe(
      'DN template used when no bind account is configured. Defaults to `<usernameAttribute>={{username}},<userSearchBase>`.'
    ),
  // NetBIOS/short domain name (e.g. "ROCHUS"), used by the iFinder
  // `domain\\username` JWT subject. Mirrors `ntlmAuth.domain`, which NTLM
  // gets from the protocol handshake; LDAP has no equivalent, so it is either
  // configured here or detected from the AD `msDS-PrincipalName` attribute.
  domain: z.string().optional(),
  groupSearchBase: z
    .string()
    .optional()
    .describe('Defaults to `baseDn`. Without either, no LDAP groups are read.'),
  groupClass: z.string().optional().describe('Defaults to the preset (groupOfNames / group).'),
  groupMemberAttribute: z.string().optional().describe('Defaults to `member`.'),
  groupMemberUserAttribute: z.string().optional().describe('Defaults to `dn`.'),
  attributeMapping: ldapAttributeMappingSchema.optional(),
  defaultGroups: z.array(z.string()).prefault([]),
  sessionTimeoutMinutes: z.number().min(1).prefault(480),
  tlsOptions: z.record(z.any()).optional()
});

const rateLimitSchema = z.object({
  default: rateLimitConfigSchema.prefault({}),
  adminApi: rateLimitConfigSchema.partial().prefault({}),
  publicApi: rateLimitConfigSchema.partial().prefault({}),
  authApi: rateLimitConfigSchema.partial().prefault({}),
  oauthApi: rateLimitConfigSchema.partial().prefault({}),
  oauthTokenApi: rateLimitConfigSchema.partial().prefault({}),
  inferenceApi: rateLimitConfigSchema.partial().prefault({}),
  provenanceVerifyApi: rateLimitConfigSchema.partial().prefault({})
});

// Accept either a boolean (true => mask) or a string mode ('off' | 'mask' |
// 'drop') so admins can be explicit about whether the IP should be truncated
// or omitted entirely.
const ipAnonymizationSchema = z.enum(['off', 'mask', 'drop']).prefault('off');

const loggingSchema = z.object({
  level: z.enum(['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly']).prefault('info'),
  format: z.enum(['json', 'text']).prefault('json'),
  file: z
    .object({
      enabled: z.boolean().prefault(false),
      path: z.string().prefault('logs/app.log'),
      maxSize: z.number().prefault(10485760), // 10MB
      maxFiles: z.number().prefault(5)
    })
    .prefault({}),
  // Optional per-component filtering (read by utils/logger.js). When enabled
  // with a non-empty filter list, only logs from the listed components are
  // emitted — except authentication components, which are always allowed
  // through while auth.debug is enabled so the auth-debug toggle keeps working.
  components: z
    .object({
      enabled: z.boolean().prefault(false),
      filter: z.array(z.string()).prefault([])
    })
    .prefault({}),
  anonymizeIp: ipAnonymizationSchema
});

const usageTrackingRetentionSchema = z
  .object({
    eventRetentionDays: z.number().prefault(90),
    dailyRetentionDays: z.number().prefault(365),
    monthlyRetentionDays: z.number().prefault(-1),
    feedbackRetentionDays: z.number().prefault(-1)
  })
  .passthrough();

/**
 * Usage limits (services/quota): the budget across all models every user gets
 * at most, and the built-in reset schedule of all token budgets — daily at
 * `dailyAt`, weekly on `weeklyOn` at `weeklyAt`, monthly on the 1st at
 * `monthlyAt`, wall-clock times in `timezone` (the server's zone when unset).
 */
const usageLimitsPlatformSchema = z
  .object({
    allModels: usageLimitBucketSchema.prefault({}),
    resets: z
      .object({
        timezone: z.string().nullable().prefault(null),
        dailyAt: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM')
          .prefault('00:00'),
        weeklyOn: z
          .enum(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'])
          .prefault('monday'),
        weeklyAt: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM')
          .prefault('00:00'),
        monthlyAt: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM')
          .prefault('00:00')
      })
      .prefault({})
  })
  .passthrough();

/**
 * A proxy URL field. Accepts:
 *  - an absolute http(s) URL, optionally with basic-auth credentials
 *  - an `${ENV_VAR}` placeholder (resolved by configCache at load time)
 *  - an `ENC[...]` value (encrypted at rest, decrypted by getProxyConfig())
 *  - the empty string, meaning "not set"
 *
 * Anything else is rejected by name so an admin save fails loudly instead of
 * silently producing an unusable agent on every outbound request.
 */
const proxyUrlSchema = z
  .string()
  .prefault('')
  .refine(
    value => {
      const trimmed = value.trim();
      if (!trimmed) return true;
      if (/^\$\{[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}$/.test(trimmed)) return true;
      if (trimmed.startsWith('ENC[') && trimmed.endsWith(']')) return true;
      try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    {
      message:
        'must be an absolute http(s) URL (e.g. http://proxy.example.com:8080), an ${ENV_VAR} placeholder, or empty'
    }
  );

/**
 * Outbound HTTP(S) proxy for everything iHub calls out to: LLM providers, web
 * search, Jira, OIDC and MCP servers. Unrelated to `proxyAuth` (inbound
 * header-based login) and `trustProxy` (inbound hop count).
 */
export const proxyConfigSchema = z
  .object({
    enabled: z
      .boolean()
      .prefault(true)
      .describe(
        'Master switch. When false no request is proxied, whatever http/https hold. Absent means enabled, so HTTP_PROXY/HTTPS_PROXY from the environment still apply.'
      ),
    http: proxyUrlSchema.describe('Proxy URL used for http:// targets'),
    https: proxyUrlSchema.describe('Proxy URL used for https:// targets'),
    noProxy: z
      .union([z.string(), z.array(z.string())])
      .prefault('')
      .describe(
        'Hosts that bypass the proxy. Comma-separated string ("localhost,.local") or array (["localhost", ".local"]). Entries: exact hostname, .example.com or *.example.com for subdomains. CIDR ranges, host:port and the catch-all "*" are not supported.'
      ),
    urlPatterns: z
      .array(z.string())
      .prefault([])
      .superRefine((patterns, ctx) => {
        patterns.forEach((pattern, index) => {
          try {
            new RegExp(pattern);
          } catch (error) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [index],
              message: `"${pattern}" is not a valid regular expression: ${error.message}`
            });
          }
        });
      })
      .describe(
        'Optional regex allowlist. When non-empty only URLs matching at least one pattern are proxied; everything else goes direct.'
      )
  })
  .passthrough();

export const platformConfigSchema = z
  .object({
    // The install-wide language: what the UI falls back to, and what web search
    // runs in when a request carries no language of its own (a workflow or
    // agent run). Edited in Admin → Customization → Localization.
    defaultLanguage: z.string().min(2).max(11).prefault('en'),
    // First-run onboarding. `configured` is set when the wizard is completed;
    // `disabled` hides the redirect to /setup for everyone (Admin → Advanced).
    setup: z
      .object({
        configured: z.boolean().optional(),
        disabled: z.boolean().prefault(false)
      })
      .passthrough()
      .optional(),
    auth: z
      .object({
        mode: z.enum(['proxy', 'local', 'oidc', 'ldap', 'ntlm', 'anonymous']).prefault('local'),
        authenticatedGroup: z.string().prefault('authenticated'),
        debug: z
          .object({
            enabled: z.boolean().prefault(false),
            maskTokens: z.boolean().prefault(true),
            redactPasswords: z.boolean().prefault(true),
            includeRawData: z.boolean().prefault(false),
            providers: z
              .object({
                oidc: z.object({ enabled: z.boolean().prefault(true) }).prefault({}),
                local: z.object({ enabled: z.boolean().prefault(true) }).prefault({}),
                proxy: z.object({ enabled: z.boolean().prefault(true) }).prefault({}),
                ldap: z.object({ enabled: z.boolean().prefault(true) }).prefault({}),
                ntlm: z.object({ enabled: z.boolean().prefault(true) }).prefault({})
              })
              .prefault({})
          })
          .prefault({})
      })
      .prefault({}),
    anonymousAuth: z
      .object({
        enabled: z.boolean().prefault(true),
        defaultGroups: z.array(z.string()).prefault(['anonymous'])
      })
      .prefault({}),
    proxyAuth: z
      .object({
        enabled: z.boolean().prefault(false),
        allowSelfSignup: z.boolean().prefault(false),
        userHeader: z.string().prefault('X-Forwarded-User'),
        groupsHeader: z.string().prefault('X-Forwarded-Groups'),
        // Where the identity headers may come from (utils/proxyAuthTrust.js):
        // addresses/subnets of trusted proxies, in `trust proxy` syntax, and/or
        // a shared secret the proxy sends in `sharedSecretHeader` (a credential
        // store reference). Without either, the headers are ignored. The list
        // defaults to the local host, so a proxy in the same pod works.
        trustedProxies: z.array(z.string()).prefault(['loopback']),
        sharedSecretRef: z.string().optional(),
        // Checked further on save and at runtime (sharedSecretHeaderProblem):
        // the header is removed from every request, so it must not be one that
        // sign-in or request handling reads.
        sharedSecretHeader: z
          .string()
          .regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, 'Must be a valid HTTP header name')
          .prefault('X-Proxy-Secret'),
        jwtProviders: z.array(jwtProviderSchema).prefault([]),
        // Name of an entry in `ldapAuth.providers` to query for the user's
        // group memberships after the proxy has identified them. When set,
        // the resulting groups are merged with any groups supplied via the
        // groups header or JWT claim before external→internal group mapping.
        ldapGroupLookupProvider: z.string().optional(),
        // Cache TTL for LDAP group lookups. Proxy auth runs on every request,
        // so results are cached per user; 0 disables caching.
        ldapGroupLookupCacheTtlSeconds: z.number().min(0).prefault(600)
      })
      .prefault({}),
    localAuth: z
      .object({
        enabled: z.boolean().prefault(false),
        // Unset means `config/users.json` in the contents directory, which
        // follows CONTENTS_DIR — see localUsersFile() in utils/contentsPath.js.
        usersFile: z.string().optional(),
        sessionTimeoutMinutes: z.number().min(1).prefault(480),
        showDemoAccounts: z.boolean().prefault(true),
        // Local users may change their own password (Settings → Password).
        // Off by default; see changeOwnPassword() in middleware/localAuth.js.
        allowPasswordChange: z.boolean().prefault(false),
        // Repeated failed sign-ins lock the account for a while; see
        // utils/loginLockout.js.
        lockout: lockoutSchema
      })
      .prefault({}),
    oidcAuth: z
      .object({
        enabled: z.boolean().prefault(false),
        allowSelfSignup: z.boolean().prefault(false),
        providers: z.array(oidcProviderSchema).prefault([])
      })
      .prefault({}),
    ldapAuth: z
      .object({
        enabled: z.boolean().prefault(false),
        allowSelfSignup: z.boolean().prefault(true),
        providers: z.array(ldapProviderSchema).prefault([]),
        // Failed binds per username, from any address; see utils/loginLockout.js.
        lockout: lockoutSchema
      })
      .prefault({}),
    ntlmAuth: z
      .object({
        enabled: z.boolean().prefault(false),
        domain: z.string().optional(),
        domainController: z.string().optional(),
        debug: z.boolean().prefault(false),
        ldapGroupLookupProvider: z.string().optional(),
        defaultGroups: z.array(z.string()).prefault([]),
        sessionTimeoutMinutes: z.number().min(1).prefault(480),
        tlsOptions: z.record(z.any()).optional(),
        options: z.record(z.any()).optional()
      })
      .prefault({}),
    rateLimit: rateLimitSchema.prefault({}),
    trustProxy: z
      .union([z.number().int().min(0), z.boolean(), z.string()])
      .prefault(1)
      .describe(
        'Express "trust proxy" setting: the number of proxy hops in front of iHub, true/false, or a comma-separated list of trusted addresses/subnets. Decides what req.ip resolves to, which is the rate-limit key and the audited client address. Set it to the real hop count — too low and every caller behind the inner proxy shares one identity (and therefore one rate-limit counter).'
      ),
    logging: loggingSchema.prefault({}),
    ssl: z
      .object({
        ignoreInvalidCertificates: z.boolean().prefault(false),
        domainWhitelist: z
          .array(z.string())
          .prefault([])
          .describe(
            'List of domains/patterns for which SSL certificate validation should be ignored. Supports wildcards (*.example.com) and exact domains (api.example.com)'
          )
      })
      .prefault({}),
    ssrf: z
      .object({
        allowedHosts: z
          .array(z.string())
          .prefault([])
          .describe(
            'Hostnames or patterns that bypass the SSRF private-IP guard for outbound HTTP calls (OpenAPI tools, MCP servers, web tools), and the hosts a short link may redirect to with an absolute URL. Use this to reach intentionally internal services. Supports wildcards (*.example.com), exact domains (api.example.com), and subdomain (.example.com) patterns.'
          )
      })
      .prefault({}),
    proxy: proxyConfigSchema.prefault({}),
    // Retired (V200): the cloud storage providers are the installations
    // `office365`, `googledrive` and `nextcloud` (config/integrations.json).
    cloudStorage: z
      .undefined({
        message:
          'platform.cloudStorage is retired; the providers are installed integrations (migration V200)'
      })
      .optional(),
    // Single source of truth for audit logging: retention + behavior + privacy.
    // (The legacy top-level `auditLog` block is migrated into here by V059.)
    audit: z
      .object({
        retentionDays: z.number().prefault(365),
        cleanupEnabled: z.boolean().prefault(true),
        includeEmail: z.boolean().prefault(false),
        verbosity: z.enum(['metadata', 'request', 'full']).prefault('metadata'),
        winstonMirror: z.boolean().prefault(false),
        anonymizeIp: ipAnonymizationSchema,
        // Audit every text read of a project item (preview, download, source
        // content). Off by default: each citation preview would be an event.
        logReads: z.boolean().prefault(false)
      })
      .passthrough()
      .prefault({}),
    usageTracking: usageTrackingRetentionSchema.prefault({}),
    usageLimits: usageLimitsPlatformSchema.prefault({}),
    // Transport ceilings for provider calls, in milliseconds (see
    // services/loop/LLMClient.js). Both fall back to the env vars
    // LLM_CONNECT_TIMEOUT_MS / LLM_STREAM_IDLE_TIMEOUT_MS when unset, and a
    // single model can override either one in its own config. 0 disables a
    // ceiling and leaves the call to the whole-call deadline
    // (REQUEST_TIMEOUT, 5 minutes by default).
    llm: z
      .object({
        // Ceiling for the phase before the provider's first response byte,
        // per attempt. Every provider call streams, so those headers arrive
        // as soon as the request is accepted and the phase measures reach
        // rather than generation.
        connectTimeoutMs: z.number().int().min(0).optional(),
        // Ceiling for the gap between two chunks of a stream that has already
        // produced one.
        streamIdleTimeoutMs: z.number().int().min(0).optional()
      })
      .passthrough()
      .prefault({}),
    // Unified runtime ledger (RunLog): one append-only JSONL per run. The
    // feature itself is gated by features.runLog; these are its settings.
    runLog: z
      .object({
        enabled: z.boolean().prefault(true),
        identityMode: z.enum(['full', 'default', 'pseudonymized']).prefault('default'),
        retentionDays: z.number().prefault(90),
        cleanupEnabled: z.boolean().prefault(true),
        flushIntervalMs: z.number().int().positive().prefault(2000),
        spillThresholdBytes: z.number().int().positive().prefault(65536)
      })
      .passthrough()
      .prefault({}),
    // Chats: every chat is stored through the storage abstraction. The chat
    // history (kept, listed chats) is gated by features.chatPersistence and
    // `enabled`; without it every chat is temporary. Both history retention
    // rules are switched off by a value of zero or less — chats are then kept
    // until an owner deletes them. Temporary chats always expire, after
    // `temporaryRetentionHours` without activity.
    // AI disclosure (EU AI Act Art. 50(1)): the first-turn notice and the wording of
    // the guardrail prompt. The guardrail only goes off through the audited EU AI Act
    // master switch (config/eu-ai-act-conformity.json): empty text means the built-in rule.
    aiDisclosure: z
      .object({
        guardrail: z
          .object({
            // Model-facing rule appended to every system prompt; empty = built-in.
            text: z.string().max(2000).prefault('')
          })
          .passthrough()
          .prefault({}),
        firstTurnNotice: z
          .object({
            // Master switch: when false no app shows the notice.
            enabled: z.boolean().prefault(true),
            // { "en": "...", "de": "..." }; empty uses the built-in text.
            text: z
              .record(z.string().regex(LANGUAGE_CODE_PATTERN), z.string().max(1000))
              .prefault({})
          })
          .passthrough()
          .prefault({})
      })
      .passthrough()
      .prefault({}),
    // AI-use acknowledgement (EU AI Act Art. 4 / 50, #3326). A user confirms a
    // configurable statement before the first chat message. `requiredVersion`
    // and `resetAt` are server-owned: only the admin actions "request again" and
    // "remove all" write them, never a settings save (see routes/admin/configs.js).
    aiAcknowledgement: z
      .object({
        enabled: z.boolean().prefault(true),
        // true: a chat request without a valid acknowledgement answers 428.
        // false: the dialog only asks and the server never refuses.
        enforce: z.boolean().prefault(true),
        requiredVersion: z.number().int().min(1).prefault(1),
        resetAt: z.string().nullable().prefault(null),
        // { "en": "...", "de": "..." }; plain text, never rendered as HTML.
        text: z.record(z.string().regex(LANGUAGE_CODE_PATTERN), z.string().max(5000)).prefault({}),
        // http(s) URL or a site-relative path; empty means no link.
        policyUrl: z
          .string()
          .max(2000)
          .refine(value => value === '' || /^(https?:\/\/\S+|\/(?!\/)\S*)$/i.test(value), {
            message: 'policyUrl must be an http(s) URL or a site-relative path'
          })
          .prefault('')
      })
      .passthrough()
      .prefault({}),
    // Provenance records and metadata (EU AI Act Art. 50(2), #3327). The record
    // store never holds output text. `retentionDays` <= 0 keeps records forever;
    // `storeRecords: false` still attaches the provenance object but keeps no store.
    provenance: z
      .object({
        retentionDays: z.number().prefault(365),
        storeRecords: z.boolean().prefault(true),
        // Who may call POST /api/eu-ai-act/provenance/_verify.
        verify: z
          .object({ access: z.enum(['authenticated', 'public']).prefault('authenticated') })
          .passthrough()
          .prefault({}),
        // Provider marks on generated images and audio (#3328).
        media: z
          .object({
            maxVerifyBytes: z.number().int().min(1024).prefault(52428800),
            readC2pa: z.boolean().prefault(true)
          })
          .passthrough()
          .prefault({}),
        // Text watermark detection (#3331). All optional: code defaults apply
        // (alpha 1e-4, minScoredTokens 200, detectorTimeoutMs 15000).
        watermark: z
          .object({
            alpha: z.number().gt(0).lt(1).optional(),
            minScoredTokens: z.number().int().min(1).optional(),
            detectorTimeoutMs: z.number().int().min(1000).max(120000).optional()
          })
          .passthrough()
          .optional()
      })
      .passthrough()
      .prefault({}),
    chats: z
      .object({
        enabled: z.boolean().prefault(true),
        retentionDays: z.number().prefault(90),
        maxChatsPerUser: z.number().prefault(200),
        maxMessagesPerChat: z.number().prefault(2000),
        temporaryRetentionHours: z.number().prefault(24),
        // Longest a group may keep chats and file originals, in days; absent or
        // 0: no cap (services/retention/retentionPolicy.js).
        groupRetentionMaxDays: z.number().int().min(0).optional(),
        // Background chat titles (#2314): after the first answer of a kept
        // chat one small model call replaces the derived title. Off by default
        // — it sends the first exchange of every chat to a model. `modelId`
        // empty means the chat's own model; a configured model is used only
        // for users whose groups may use it.
        titles: z
          .object({
            enabled: z.boolean().prefault(false),
            modelId: z.string().prefault('')
          })
          .passthrough()
          .prefault({}),
        // Condensing a long tool loop (#3819): the model that writes the
        // findings digest. Empty means the chat's own model; a configured
        // model is used only for users whose groups may use it.
        compaction: z
          .object({
            modelId: z.string().prefault('')
          })
          .passthrough()
          .prefault({}),
        // Chat evidence record (#3687): per stored answer, what went into
        // every model call and tool call. `maxContentBytes` caps one item (a
        // tool result, a message); a larger one keeps only its hash and size.
        evidence: z
          .object({
            enabled: z.boolean().prefault(true),
            maxContentBytes: z
              .number()
              .int()
              .positive()
              .prefault(10 * 1024 * 1024)
          })
          .passthrough()
          .prefault({}),
        // Whether people may export all chats of their own (`services/chatExport`). Switched on
        // **Admin → Governance**. Off by default: it is a way for data to leave iHub.
        ownExport: z
          .object({ enabled: z.boolean().prefault(false) })
          .passthrough()
          .prefault({}),
        // Chat sharing: read-only links onto stored chats, gated by
        // features.chatSharing. The three `allow*` switches decide which
        // audiences an owner may pick; the caps bound what a link may be
        // configured with, zero or less meaning "no cap" as everywhere here.
        sharing: z
          .object({
            enabled: z.boolean().prefault(true),
            allowUsers: z.boolean().prefault(true),
            allowAuthenticated: z.boolean().prefault(true),
            allowPublic: z.boolean().prefault(true),
            defaultExpiryDays: z.number().prefault(0),
            maxExpiryDays: z.number().prefault(0),
            maxViewsCap: z.number().prefault(0)
          })
          .passthrough()
          .prefault({})
      })
      .passthrough()
      .prefault({}),
    // Uploaded files of chats and scheduled tasks (`services/chatFiles`).
    // `storageMode` decides what the server keeps: `original_and_text` (the
    // file and its text), `server_text_only` (the text; the file is dropped
    // after extraction) or `client_text_only` (the browser extracts, only text
    // is uploaded). Originals older than `originalRetentionDays` are removed
    // (the text stays with the chat); zero or less keeps them as long as the
    // chat. Quotas of zero or less mean "no cap".
    uploads: z
      .object({
        enabled: z.boolean().prefault(true),
        storageMode: z
          .enum(['original_and_text', 'server_text_only', 'client_text_only'])
          .prefault('original_and_text'),
        originalRetentionDays: z.number().prefault(14),
        evictOldestOriginalsOnQuota: z.boolean().prefault(true),
        // Opt-in (#3986): an image or a scanned PDF attached to a chat is read by
        // the OCR model (`ocr.modelId`) once, and the chat model gets its text
        // instead of page images. Overridable per app (`app.uploads.recognizeText`).
        recognizeText: z.boolean().prefault(false),
        quotas: z
          .object({
            maxFileBytes: z.number().prefault(25 * 1024 * 1024),
            maxChatBytes: z.number().prefault(100 * 1024 * 1024),
            maxChatFiles: z.number().prefault(25),
            maxUserBytes: z.number().prefault(1024 * 1024 * 1024),
            maxServerBytes: z.number().prefault(50 * 1024 * 1024 * 1024),
            // Files an Inference API user keeps through /v1/files (scope `user`).
            maxApiFiles: z.number().prefault(200),
            maxApiBytes: z.number().prefault(1024 * 1024 * 1024)
          })
          .passthrough()
          .prefault({})
      })
      .passthrough()
      .prefault({}),
    // Text recognition at upload (#3986): the engine that reads images and the
    // scanned pages of PDFs once, when they are uploaded or picked
    // (`services/ocr/textRecognition.js`): a vision-capable model (`engine:
    // "model"`, `modelId`; no model, no recognition) or an installed OCR
    // integration. `maxPages` caps the pages recognized per document.
    ocr: z
      .object({
        // `model` (the vision model below) or the id of an installed
        // integration of type `ocr` (e.g. the iFinder OCR service).
        engine: z.string().min(1).max(200).prefault('model'),
        modelId: z.string().nullable().prefault(null),
        maxPages: z.number().int().positive().prefault(50),
        // Which pages of a PDF with a text layer are recognized: `scanned`
        // (only pages without text), `smart` (also pages where pictures or
        // drawings cover at least `minFigurePercent` of the page) or `all`.
        pages: z.enum(['scanned', 'smart', 'all']).prefault('smart'),
        minFigurePercent: z.number().int().min(1).max(100).prefault(20)
      })
      .passthrough()
      .prefault({}),
    // User prompts: prompts signed-in users keep in the prompt library and
    // share with users, groups or everyone. Stored through the storage
    // abstraction; `maxPromptsPerUser` of zero or less means no limit. When
    // `sharing.restrictToGroups` names groups, only their members may share
    // with groups or with everyone.
    userPrompts: z
      .object({
        enabled: z.boolean().prefault(true),
        maxPromptsPerUser: z.number().prefault(0),
        maxVersions: z.number().prefault(50),
        sharing: z
          .object({
            allowUsers: z.boolean().prefault(true),
            allowGroups: z.boolean().prefault(true),
            allowEveryone: z.boolean().prefault(true),
            restrictToGroups: z.array(z.string()).prefault([])
          })
          .passthrough()
          .prefault({})
      })
      .passthrough()
      .prefault({}),
    // Web search: `pageReader: false` keeps the page reader (`read_url`), the
    // tool that opens a result's page, off for every app, workflow node and
    // agent. Left out, it is on. Migration V230 sets it for an install whose
    // `contents/tools/read_url.json` said `enabled: false`.
    webSearch: z
      .object({
        pageReader: z.boolean().optional()
      })
      .passthrough()
      .optional(),
    // User skills: skills signed-in users write themselves (instructions plus
    // text files) and share with users, groups or everyone. Stored through the
    // storage abstraction; `maxSkillsPerUser` of zero or less means no limit.
    // When `sharing.restrictToGroups` names groups, only their members may
    // share with groups or with everyone.
    userSkills: z
      .object({
        enabled: z.boolean().prefault(true),
        maxSkillsPerUser: z.number().prefault(50),
        maxVersions: z.number().prefault(50),
        maxSkillSizeKB: z.number().prefault(256),
        maxFilesPerSkill: z.number().prefault(20),
        sharing: z
          .object({
            allowUsers: z.boolean().prefault(true),
            allowGroups: z.boolean().prefault(true),
            allowEveryone: z.boolean().prefault(true),
            restrictToGroups: z.array(z.string()).prefault([])
          })
          .passthrough()
          .prefault({})
      })
      .passthrough()
      .prefault({}),
    // App drafts with AI (feature `appGenerator`): `modelId` names the chat
    // model that prepares a draft, for admin and personal apps alike. Unset or
    // empty means the automatic choice (the standard chat model among those the
    // caller may use). A configured model is used only for callers whose groups
    // may use it; everyone else gets the automatic choice. Read through
    // `services/appGenerator.js` (`appGeneratorSettings`).
    appGenerator: z
      .object({
        modelId: z.string().max(200).optional()
      })
      .passthrough()
      .optional(),
    // Personal workflows (feature `userWorkflows`): step-by-step workflows users
    // build themselves. `maxWorkflowsPerUser` of zero means no limit;
    // `capabilities.integrations` names each installation with the actions a
    // personal workflow may call, never the installation `ihub`. Read through
    // `services/userWorkflows/userWorkflowSettings.js`.
    userWorkflows: z
      .object({
        limits: z
          .object({
            maxWorkflowsPerUser: z.number().int().prefault(20),
            maxVersions: z.number().int().prefault(20),
            ownerSnapshotMaxAgeDays: z.number().int().prefault(30)
          })
          .passthrough()
          .prefault({}),
        sharing: z
          .object({
            allowUsers: z.boolean().prefault(true),
            allowGroups: z.boolean().prefault(true),
            allowEveryone: z.boolean().prefault(false)
          })
          .passthrough()
          .prefault({}),
        capabilities: z
          .object({
            modelChoice: z.boolean().prefault(true),
            webSearch: z.boolean().prefault(false),
            integrations: z
              .array(
                z
                  .object({
                    id: z
                      .string()
                      .min(1)
                      .refine(id => id !== 'ihub', {
                        message: 'The installation "ihub" cannot be allowed for personal workflows'
                      }),
                    actions: z.array(z.string().min(1)).min(1)
                  })
                  .strict()
              )
              .prefault([])
          })
          .passthrough()
          .prefault({}),
        // When a personal workflow may run without a person (permission
        // `userWorkflowTriggers`): the shortest time between two scheduled
        // runs, and the runs one webhook may start in an hour.
        triggers: z
          .object({
            minIntervalMinutes: z.number().int().min(1).prefault(60),
            webhookRunsPerHour: z.number().int().min(0).prefault(20)
          })
          .passthrough()
          .prefault({})
      })
      .passthrough()
      .prefault({}),
    // Workflows: the limits of a plan that a run writes itself (a planned
    // agent run). Each value is a whole number from 1 to its ceiling in
    // `services/workflow/v2/planLimits.js`; an unset value is the default.
    workflows: z
      .object({
        plan: z
          .object({
            maxSteps: z.number().int().min(1).max(PLAN_LIMIT_CEILINGS.maxSteps).optional(),
            maxRevisions: z.number().int().min(1).max(PLAN_LIMIT_CEILINGS.maxRevisions).optional(),
            maxDepth: z.number().int().min(1).max(PLAN_LIMIT_CEILINGS.maxDepth).optional(),
            maxForEachItems: z
              .number()
              .int()
              .min(1)
              .max(PLAN_LIMIT_CEILINGS.maxForEachItems)
              .optional(),
            maxForEachWidth: z
              .number()
              .int()
              .min(1)
              .max(PLAN_LIMIT_CEILINGS.maxForEachWidth)
              .optional()
          })
          .passthrough()
          .optional()
      })
      .passthrough()
      .optional(),
    // Agents (feature `agents`): how many one person may have (0: no limit)
    // and how many versions of each are kept (0: all). Read through
    // `services/agents/agentSettings.js`.
    agents: z
      .object({
        maxAgentsPerUser: z.number().int().min(0).optional(),
        maxVersions: z.number().int().min(0).optional(),
        // Days the record of what agents changed is kept (0: forever).
        changeRetentionDays: z.number().int().min(0).optional(),
        // When an agent needs attention, and when administrators hear of it (0: never).
        attention: z
          .object({
            waitingHours: z.number().int().min(0).optional(),
            failedRuns: z.number().int().min(0).optional(),
            sameCallTimes: z.number().int().min(0).optional(),
            adminNoticeHours: z.number().int().min(0).optional()
          })
          .optional(),
        // Tokens an agent's own identity may use across all models, per window
        // (-1: unlimited), unless the admin sets its own on the agent.
        identityUsageLimits: z
          .object({
            day: z.number().int().min(-1).optional(),
            week: z.number().int().min(-1).optional(),
            month: z.number().int().min(-1).optional()
          })
          .optional()
      })
      .passthrough()
      .optional(),
    // Personal apps (feature `userApps`): apps users build themselves. The
    // parts `limits` and `sharing` follow `projects`; `maxAppsPerUser` of zero
    // means no limit and `ownerSnapshotMaxAgeDays` of zero never distrusts an
    // owner's stored groups. `capabilities` says what a personal app may use
    // at all; `capabilities.integrations` names each installation with its
    // actions, and never the installation `ihub`. Read through
    // `services/userApps/userAppSettings.js`.
    userApps: z
      .object({
        limits: z
          .object({
            maxAppsPerUser: z.number().int().prefault(20),
            maxOpenOffersPerUser: z.number().int().prefault(5),
            ownerSnapshotMaxAgeDays: z.number().int().prefault(30)
          })
          .passthrough()
          .prefault({}),
        sharing: z
          .object({
            allowUsers: z.boolean().prefault(true),
            allowGroups: z.boolean().prefault(true),
            allowEveryone: z.boolean().prefault(false),
            allowPublish: z.boolean().prefault(false)
          })
          .passthrough()
          .prefault({}),
        capabilities: z
          .object({
            modelChoice: z.boolean().prefault(true),
            upload: z.boolean().prefault(true),
            webSearch: z.boolean().prefault(false),
            skills: z.boolean().prefault(false),
            projects: z.boolean().prefault(true),
            integrations: z
              .array(
                z
                  .object({
                    id: z
                      .string()
                      .min(1)
                      .refine(id => id !== 'ihub', {
                        message: 'The installation "ihub" cannot be allowed for personal apps'
                      }),
                    actions: z.array(z.string().min(1)).min(1)
                  })
                  .strict()
              )
              .prefault([]),
            // The most pages the page reader may open for one answer of a personal app.
            webSearchLimits: z
              .object({ maxPageReads: z.number().int().prefault(10) })
              .passthrough()
              .prefault({})
          })
          .passthrough()
          .prefault({}),
        publishing: z
          .object({
            adminEnables: z.enum(['withTools', 'always']).prefault('withTools')
          })
          .passthrough()
          .prefault({}),
        blockedOwners: z.array(z.string()).prefault([])
      })
      .passthrough()
      .prefault({}),
    // Artifacts: what a run produced that is worth keeping in its own right —
    // a chat turn's generated image today, a workflow's report or an agent's
    // output next. One store for every producer, so this block is not under
    // `chats`. Artifacts are the one thing a run produces that is measured in
    // megabytes, so an admin can switch them off without giving up stored
    // transcripts, and the two caps (bytes per artifact, artifacts one
    // producer records in one go) bound what a single step can write. Zero or
    // less removes a cap, like the retention rules above.
    artifacts: z
      .object({
        enabled: z.boolean().prefault(true),
        maxBytes: z.number().prefault(10485760),
        maxPerBatch: z.number().prefault(8),
        // One ZIP archive: a download of several artifacts, or one the
        // `create_zip` tool builds. Files in it, and bytes before compression.
        maxZipFiles: z.number().prefault(200),
        maxZipBytes: z.number().prefault(104857600),
        // CDN hosts an HTML artifact's preview may load scripts and
        // stylesheets from (shared/artifactPreview.js). Absent: the defaults;
        // [] keeps the preview offline. Entries that are not plain hosts are
        // dropped when the policy is built.
        scriptHosts: z.array(z.string()).optional(),
        // Library kit (#3822): `<script data-ihub-lib="chart.js">` markers in an
        // HTML artifact become the vetted libraries iHub ships
        // (shared/artifactLibraries.js), so charts work without a CDN.
        libraryKit: z
          .object({ enabled: z.boolean().prefault(true) })
          .passthrough()
          .prefault({}),
        // Edit in draw.io: a `.drawio` file in a chat opens in the draw.io
        // editor (embed mode) at `url`; Save keeps the edited diagram as a new
        // file next to the original. `url` is the editor's address, the public
        // https://embed.diagrams.net/ or an installation's own draw.io server.
        diagramEditor: z
          .object({
            enabled: z.boolean().prefault(true),
            url: z.string().prefault('https://embed.diagrams.net/')
          })
          .passthrough()
          .prefault({})
      })
      .passthrough()
      .prefault({}),
    // Workflow execution state: the checkpoint a paused run resumes from and
    // the record a finished one leaves behind. Nothing deleted these on a
    // timer before, so a busy installation accumulated every state it ever
    // wrote. Only terminal executions are swept; `retentionDays` of zero or
    // less keeps them forever, and `cleanupEnabled: false` stops the sweep
    // without changing the window.
    workflowState: z
      .object({
        retentionDays: z.number().prefault(30),
        cleanupEnabled: z.boolean().prefault(true)
      })
      .passthrough()
      .prefault({}),
    // Runs (#3772, #3781): every run limit in one block, defaults in code
    // (`validators/runLimitsSchema.js`, table in docs/usage-limits.md).
    // Groups lower the per-user and per-run limits for their members
    // (`runLimits` in groups.json, `services/run/limits.js`). Read on every
    // run, so a change applies to the next one without a restart.
    // `chatOnRunService` is an internal kill switch, not in Admin → Features:
    // false runs chat turns, scheduled runs and the app turns of the inference
    // API on the agent loop directly, as before they moved onto the run
    // service (and a scheduled run of an admin keeps the admin rights). Absent
    // means true. Needs a server restart (each turn reads it once, when it
    // starts); removed one release after it shipped.
    // `chatJobs` (#3777, default true) runs the turn of a kept chat as a
    // stored job that outlives its request and continues after a restart;
    // `false` is the rollback, and `chatOnRunService: false` resolves it to
    // false. `POST /api/chats/{chatId}/messages` exists either way.
    runs: runsConfigSchema.prefault({}),
    // Scheduled tasks: prompts users save to run by themselves, gated by
    // features.scheduledTasks (and durable chats, since every run is a chat).
    // Zero turns off `maxTasksPerUser`, `maxConsecutiveFailures`,
    // `runRetentionDays`, `maxRunsPerTask` and `maxRunChatsPerTask`. `memoryEnabled` switches the
    // notes a task keeps between runs off for the whole installation (the notes
    // are kept, runs do not use them); `memoryMaxChars` caps one task's notes
    // and `maxHistoryReadChars` what one `get_task_run` call returns. How many
    // runs execute at once is `runs.unattended` (moved there by V279).
    scheduledTasks: z
      .object({
        enabled: z.boolean().prefault(true),
        maxTasksPerUser: z.number().prefault(10),
        minIntervalMinutes: z.number().prefault(15),
        staggerMinutes: z.number().prefault(5),
        catchUpWindowHours: z.number().prefault(24),
        maxConsecutiveFailures: z.number().prefault(3),
        approvalTimeoutHours: z.number().prefault(24),
        modelWaitHours: z.number().prefault(24),
        runRetentionDays: z.number().prefault(90),
        maxRunsPerTask: z.number().prefault(0),
        maxRunChatsPerTask: z.number().prefault(20),
        maxInstructionLength: z.number().prefault(8000),
        maxRunMinutes: z.number().prefault(30),
        memoryEnabled: z.boolean().prefault(true),
        memoryMaxChars: z.number().prefault(16000),
        maxHistoryReadChars: z.number().prefault(8000)
      })
      .passthrough()
      .prefault({}),
    // Document translation (features.documentTranslation). Absent means the defaults of
    // `services/translation/translationSettings.js`.
    documentTranslation: z
      .object({
        retentionHours: z.number().int().min(1).max(8760).optional(),
        maxJobMinutes: z.number().int().min(5).max(1440).optional(),
        maxConcurrentJobs: z.number().int().min(1).max(100).optional(),
        callsPerJob: z.number().int().min(1).max(16).optional()
      })
      .passthrough()
      .optional(),
    // PDF accessibility repair (features.pdfAccessibility). Absent means the defaults of
    // `services/documents/accessibility/service/repairSettings.js`. `modelId`: describes pictures
    // and looks at pages; `readScans`: read scanned pages with text recognition (default true);
    // `reviewPages`: a model that reads images may look at how pages are read (default true);
    // `veraPdfUrl`: the address of a veraPDF REST service that checks each repaired file.
    pdfAccessibility: z
      .object({
        retentionHours: z.number().int().min(1).max(8760).optional(),
        maxConcurrentJobs: z.number().int().min(1).max(50).optional(),
        filesAtOnce: z.number().int().min(1).max(16).optional(),
        maxFiles: z.number().int().min(1).max(100000).optional(),
        maxUploadMB: z.number().int().min(1).max(10240).optional(),
        maxUnpackedMB: z.number().int().min(1).max(102400).optional(),
        maxFileMB: z.number().int().min(1).max(1024).optional(),
        maxPagesPerFile: z.number().int().min(1).max(20000).optional(),
        maxMinutesPerFile: z.number().int().min(1).max(240).optional(),
        workerMemoryMB: z.number().int().min(256).max(16384).optional(),
        readScans: z.boolean().optional(),
        reviewPages: z.boolean().optional(),
        modelId: z.string().max(200).optional(),
        veraPdfUrl: z.union([z.literal(''), zHttpUrl('veraPDF address')]).optional()
      })
      .passthrough()
      .optional(),
    // Follow-ups (#3197, features.followUps): a chat wakes itself once at a
    // later time. Absent means the defaults of `followUpSettings.js`
    // (maxPendingPerUser 20, maxDelayDays 30, minDelayMinutes 5,
    // maxChainLength 3, maxLatenessMinutes 60, maxPromptLength 2000).
    followUps: z
      .object({
        maxPendingPerUser: z.number().int().min(1).max(1000).optional(),
        maxDelayDays: z.number().int().min(1).max(366).optional(),
        minDelayMinutes: z.number().int().min(0).max(1440).optional(),
        maxChainLength: z.number().int().min(1).max(10).optional(),
        maxLatenessMinutes: z.number().int().min(0).max(1440).optional(),
        maxPromptLength: z.number().int().min(100).max(8000).optional()
      })
      .passthrough()
      .optional(),
    // iFinder and iAssistant are installed integrations (config/integrations.json),
    // not platform settings, since V192.
    // Projects (#1036): the one container for documents, instructions and
    // chats. `tierPolicy` `both` or `ifinder` also lists the user's iFinder
    // smart collections as read-only projects (needs the iFinder installation);
    // creating projects in the iFinder tier is not part of this version.
    // `limits.maxFiles` may not exceed MAX_FILES_CEILING; `maxProjectsPerUser`
    // of zero or less means no cap; `retentionDays` of zero or less keeps user
    // projects until deleted. `kinds` switches item kinds off by id.
    projects: z
      .object({
        tierPolicy: z.enum(['ihub', 'both', 'ifinder']).prefault('ihub'),
        // The app a project chat starts in when the project names none.
        defaultAppId: z.string().max(100).optional(),
        limits: z
          .object({
            maxFiles: z.number().int().min(1).max(MAX_FILES_CEILING).prefault(100),
            maxFileBytes: z.number().int().positive().prefault(20971520),
            maxProjectBytes: z.number().int().positive().prefault(524288000),
            maxProjectsPerUser: z.number().int().prefault(20),
            // Pages per website search; the default is in `projectSettings.js`.
            maxCrawlPages: z.number().int().min(1).max(MAX_CRAWL_PAGES_CEILING).optional()
          })
          .passthrough()
          .prefault({}),
        sharing: z
          .object({
            allowUsers: z.boolean().prefault(true),
            allowGroups: z.boolean().prefault(true),
            allowEveryone: z.boolean().prefault(false)
          })
          .passthrough()
          .prefault({}),
        retentionDays: z.number().prefault(0),
        // The admin's upper bound of the load-all budget (tokens). Absent: no cap,
        // the budget is 40 % of the model's context window (`loadAllBudget`).
        loadAllMaxTokens: z.number().int().positive().optional(),
        // The knowledge modes users may choose for a project or a chat (#3538);
        // absent offers all. `auto` is always offered.
        knowledgeModes: z.array(z.enum(KNOWLEDGE_MODES)).min(1).optional(),
        // How long a file downloaded from a website is kept before it is
        // downloaded again, and how long a web page's read is cached (#3536):
        // seconds, or 'never'. Projects and items may set their own.
        refreshTtl: zRefreshTtl.prefault(DEFAULT_REFRESH_TTL_SECONDS),
        // When outdated snapshots are refreshed (#3622): `auto` in the background
        // while a project is used, `onDemand` only when it is used; and the days
        // without use after which an `auto` project counts as idle (0: never).
        refreshMode: zRefreshMode.prefault(DEFAULT_REFRESH_MODE),
        refreshIdleDays: z.number().int().min(0).max(3650).prefault(DEFAULT_REFRESH_IDLE_DAYS),
        // How long a reader waits for the outdated documents of its projects
        // to be refreshed before it reads them (0: not at all).
        refreshWaitSeconds: z
          .number()
          .int()
          .min(0)
          .max(MAX_REFRESH_WAIT_SECONDS)
          .prefault(DEFAULT_REFRESH_WAIT_SECONDS),
        // Per-process caches of project knowledge (#3650). Absent: 32 indexes
        // within 10 % of the heap, item text within 6 % (the built-in budgets,
        // which keep their old ceilings). A set `maxHeapShare` replaces the
        // ceiling, so a larger heap can hold a larger working set.
        indexCache: z
          .object({
            maxEntries: z.number().int().min(1).max(MAX_INDEX_CACHE_ENTRIES).optional(),
            maxHeapShare: z.number().min(MIN_CACHE_HEAP_SHARE).max(MAX_CACHE_HEAP_SHARE).optional()
          })
          .passthrough()
          .optional(),
        textCache: z
          .object({
            maxHeapShare: z.number().min(MIN_CACHE_HEAP_SHARE).max(MAX_CACHE_HEAP_SHARE).optional()
          })
          .passthrough()
          .optional(),
        // The thread that reads uploaded files off the event loop (#3649), one
        // per server process: the time and heap one file may use. Absent: 60 s
        // per file, 1 GB of heap.
        extraction: z
          .object({
            timeoutMs: z
              .number()
              .int()
              .min(MIN_EXTRACTION_TIMEOUT_MS)
              .max(MAX_EXTRACTION_TIMEOUT_MS)
              .optional(),
            memoryMb: z
              .number()
              .int()
              .min(MIN_EXTRACTION_MEMORY_MB)
              .max(MAX_EXTRACTION_MEMORY_MB)
              .optional()
          })
          .passthrough()
          .optional(),
        // Threads per server process that build and search project indexes
        // off the event loop. Absent: 2; 0 searches on the event loop.
        search: z
          .object({ threads: z.number().int().min(0).max(MAX_SEARCH_THREADS).optional() })
          .passthrough()
          .optional(),
        kinds: z.record(z.string(), z.boolean()).prefault({}),
        encryption: z
          .object({ keyProvider: z.string().prefault('local-file') })
          .passthrough()
          .prefault({}),
        // The malware scan hook of the upload pipeline (spec 3 §7): `none`,
        // or `command` with a scanner binary and `{path}` for the file.
        scan: z
          .object({
            provider: z.enum(['none', 'command']).prefault('none'),
            command: z.string().max(1000).prefault(''),
            timeoutMs: z.number().int().positive().prefault(30000),
            onError: z.enum(['reject', 'allow']).prefault('reject')
          })
          .passthrough()
          .prefault({}),
        ingest: z
          .object({
            // Jobs at once per server process, each fetching its source first.
            fetchConcurrency: z
              .number()
              .int()
              .min(1)
              .max(MAX_FETCH_CONCURRENCY)
              .prefault(DEFAULT_FETCH_CONCURRENCY),
            staleAfterMinutes: z.number().int().positive().prefault(30)
          })
          .passthrough()
          .prefault({})
      })
      .passthrough()
      .prefault({}),
    // The shared OpenSearch connection, set on Admin → System → OpenSearch.
    // Features that keep data in OpenSearch use it (today: the notification
    // center, `notifications.storage.type: "opensearch"`). Optional and absent
    // by default, so saving the platform configuration never writes it.
    // The password and API key are encrypted at rest.
    opensearch: z
      .object({
        url: z
          .string()
          .optional()
          .describe(
            'Base URL of the OpenSearch cluster, e.g. https://opensearch.example.internal:9200. Override per environment with IHUB_OPENSEARCH_URL.'
          ),
        username: z
          .string()
          .optional()
          .describe('User for basic authentication. Override with IHUB_OPENSEARCH_USERNAME.'),
        password: z
          .string()
          .optional()
          .describe(
            'Password for basic authentication, encrypted at rest. Override with IHUB_OPENSEARCH_PASSWORD.'
          ),
        apiKey: z
          .string()
          .optional()
          .describe(
            'API key, sent as "Authorization: ApiKey <key>" instead of basic authentication; encrypted at rest. Override with IHUB_OPENSEARCH_API_KEY.'
          )
      })
      .passthrough()
      .optional(),
    // Storage abstraction: which provider backs runtime data (documents,
    // append-logs, locks, change events). Durable chats are its first consumer
    // — `server/storage/bootstrap.js` brings this provider up at boot and the
    // chat repository writes through it. `provider` is a free string rather than an
    // enum so an install can be pre-configured for a provider a later release
    // registers, without failing platform validation on the older one.
    storage: z
      .object({
        provider: z
          .string()
          .prefault('filesystem')
          .describe(
            'Storage provider backing runtime data. Only "filesystem" ships today; override per environment with IHUB_STORAGE_PROVIDER. Changing it requires a restart.'
          ),
        filesystem: z
          .object({
            dataDir: z
              .string()
              .prefault('data')
              .describe('Directory under contents/ holding storage data.'),
            flushIntervalMs: z
              .number()
              .int()
              .positive()
              .prefault(2000)
              .describe('Debounce for buffered append-log writes.'),
            fenceSweepHour: z
              .number()
              .int()
              .min(0)
              .max(23)
              .optional()
              .describe(
                'Local hour (0-23) of the nightly removal of lock files nobody used for a day. Default 3.'
              )
          })
          .passthrough()
          .prefault({}),
        // Encryption at rest of what the storage provider keeps. Today it
        // covers blobs, on the filesystem and on S3 alike. Off by default
        // here, so an existing installation behaves as before and nothing is
        // converted without the administrator's decision;
        // `server/defaults/config/platform.json` switches it on for a fresh
        // installation. Read from the raw file at storage bootstrap.
        encryption: z
          .object({
            enabled: z
              .boolean()
              .prefault(false)
              .describe(
                'Encrypt stored files at rest with the master key (contents/.encryption-key or TOKEN_ENCRYPTION_KEY): every blob, on the filesystem and in an S3 bucket alike (uploaded files and their extracted text and page images, artifacts, evidence content, project texts, website corpus pages). Each file gets its own data key, wrapped by the master key. Not covered yet: documents (chats, metadata), the run journal, configuration, logs. On: every write is encrypted; on local disk, files stored before stay readable until "npm run storage:encrypt" (server stopped) converts them; an S3 bucket with unencrypted files must be converted before a server starts on it. Off: writes are plaintext; files encrypted earlier are still decrypted. Changing it requires a restart. Back up the master key separately from the data: without it encrypted files cannot be read.'
              )
          })
          .passthrough()
          .prefault({}),
        // Where blobs go (uploads, extracted text, artifacts, evidence content,
        // corpus pages). Optional and absent by default: without it they stay
        // on `provider`. Documents, logs and locks always stay on `provider`.
        // Read from the raw file at storage bootstrap and validated there in
        // full (`storage/providers/s3/s3Config.js`), with the defaults named
        // below; nothing here has a prefault, so saving the platform
        // configuration never writes this block into a file that has none.
        blobs: z
          .object({
            provider: z
              .string()
              .optional()
              .describe(
                'Where blobs are stored: "default" (the storage provider itself) or "s3". Override per environment with IHUB_STORAGE_BLOBS_PROVIDER. Changing it requires a restart, and existing blobs are not moved.'
              ),
            s3: z
              .object({
                endpoint: z
                  .string()
                  .optional()
                  .describe(
                    'URL of the S3-compatible service, e.g. https://s3.example.internal:7070. Empty means AWS S3 in "region". Plain http is refused unless the host is this machine or allowInsecureHttp is true.'
                  ),
                region: z.string().optional().describe('Region. Default us-east-1.'),
                bucket: z
                  .string()
                  .optional()
                  .describe('Bucket name. The bucket must exist; iHub never creates one.'),
                prefix: z
                  .string()
                  .optional()
                  .describe(
                    'Key prefix inside the bucket. Use one bucket or prefix per installation.'
                  ),
                accessKeyId: z.string().optional().describe('Access key ID, or ${ENV_VAR}.'),
                secretAccessKey: z
                  .string()
                  .optional()
                  .describe(
                    'Secret access key: ${ENV_VAR}, or a value that is encrypted at rest (ENC[...]) when the platform configuration is saved.'
                  ),
                forcePathStyle: z
                  .boolean()
                  .optional()
                  .describe('Address the bucket in the path, not the host name. Default true.'),
                allowInsecureHttp: z
                  .boolean()
                  .optional()
                  .describe('Accept a plain http endpoint on another host. Default false.'),
                maxObjectBytes: z
                  .number()
                  .int()
                  .min(1000)
                  .optional()
                  .describe(
                    'Largest blob accepted, in bytes before encryption. At least 1000. Default 128 MiB.'
                  ),
                connectTimeoutMs: z.number().int().positive().optional().describe('Default 5000.'),
                requestTimeoutMs: z
                  .number()
                  .int()
                  .positive()
                  .optional()
                  .describe('Time one attempt may wait for the response. Default 60000.'),
                operationTimeoutMs: z
                  .number()
                  .int()
                  .positive()
                  .optional()
                  .describe(
                    'Longest one blob call may take with all its attempts, before the allowance for its size (minThroughputBytesPerSecond). Default 30000.'
                  ),
                minThroughputBytesPerSecond: z
                  .number()
                  .int()
                  .positive()
                  .optional()
                  .describe(
                    'Slowest transfer that is still accepted, in bytes per second: an upload or download is given its size divided by this on top of the timeouts. Default 1048576 (1 MiB/s); lower it for a slow link.'
                  ),
                maxAttempts: z
                  .number()
                  .int()
                  .min(1)
                  .max(10)
                  .optional()
                  .describe('Attempts per request, retries included. Default 3.')
              })
              .passthrough()
              .optional()
          })
          .passthrough()
          .optional()
      })
      .passthrough()
      .prefault({}),
    // Voice: dictation (the microphone button) and read aloud. Transcription
    // and TTS endpoints and keys live on their models (Admin → Models); this
    // block only picks which ones are used. Record/upload transcription uses
    // the transcription model selected in the chat.
    // In-place updates of binary installations (Admin → Updates). Archives must
    // carry a signature from a trusted key: the release keys built into iHub
    // (server/update/trustedKeys.js) or one listed here. `allowUnsigned`
    // lets an admin install an unsigned archive after typing its version.
    update: z
      .object({
        allowUnsigned: z.boolean().prefault(false),
        trustedPublicKeys: z
          .array(
            z.union([
              z.string(),
              z.object({ label: z.string().optional(), publicKey: z.string() }).passthrough()
            ])
          )
          .prefault([]),
        maxUploadSizeMB: z.number().int().positive().max(10240).prefault(1024)
      })
      .passthrough()
      .prefault({}),
    speech: z
      .object({
        // Dictation service for every app whose settings.speechRecognition.service
        // is "default" (or unset). Apps can still pin a service of their own.
        // "model" streams the microphone through iHub to dictation.modelId.
        defaultService: z.enum(['browser', 'azure', 'model']).prefault('browser'),
        dictation: z
          .object({
            // A `modelType: "transcription"` model; used when defaultService
            // is "model".
            modelId: z.string().prefault('')
          })
          .passthrough()
          .prefault({}),
        // Read aloud: a play button on every chat message, spoken by the
        // `modelType: "tts"` model `defaultModelId`. Apps opt out with
        // features.textToSpeech: false.
        tts: z
          .object({
            enabled: z.boolean().prefault(false),
            defaultModelId: z.string().prefault(''),
            // Most characters of speakable text (after Markdown is stripped)
            // one message may be read; the rest is cut. Optional; the code
            // default is 20,000.
            maxCharacters: z.number().int().positive().max(200000).optional()
          })
          .passthrough()
          .prefault({}),
        // Voice mode: a spoken conversation with an app (feature flag
        // `voiceMode`). It uses the speech service the app's voice input
        // resolves to for listening and the `modelType: "tts"` model below for
        // speaking. Resolved against the app's `inputMode.voiceMode` by
        // shared/voiceMode.js.
        voiceMode: z
          .object({
            enabled: z.boolean().prefault(false),
            // Voice mode for apps that do not set inputMode.voiceMode.enabled.
            appDefault: z.boolean().prefault(false),
            // A `modelType: "tts"` model; empty uses speech.tts.defaultModelId.
            ttsModelId: z.string().prefault(''),
            listeningStyle: z.enum(VOICE_LISTENING_STYLES).prefault('hands-free'),
            // Speaking over the app stops it.
            bargeIn: z.boolean().prefault(true),
            // How long a pause ends the user's turn (hands-free).
            endOfTurnSilenceMs: z
              .number()
              .int()
              .min(VOICE_END_OF_TURN_SILENCE_RANGE_MS.min)
              .max(VOICE_END_OF_TURN_SILENCE_RANGE_MS.max)
              .prefault(800),
            // Reasoning level for voice turns; reasoning models add seconds of
            // silence. Used only when the request and the app set none.
            thinkingLevel: z.enum(VOICE_THINKING_LEVELS).prefault('low'),
            maxSessionMinutes: z
              .number()
              .int()
              .min(VOICE_MAX_SESSION_RANGE_MINUTES.min)
              .max(VOICE_MAX_SESSION_RANGE_MINUTES.max)
              .prefault(30),
            // Replaces the built-in voice style instruction, per language:
            // { "en": "...", "de": "..." }. The request language wins, then
            // "en", then the built-in text. Blank entries are ignored.
            systemPrompt: z
              .record(
                z.string().regex(LANGUAGE_CODE_PATTERN),
                z.string().max(VOICE_INSTRUCTION_MAX_CHARS)
              )
              .prefault({})
          })
          .passthrough()
          .prefault({}),
        // Resource guards for the transcription WebSocket proxy, which every
        // model-based dictation and transcription session runs through (each
        // pins an upstream session). Optional; sane defaults applied in code.
        realtime: z
          .object({
            maxConnections: z.number().int().positive().optional(),
            maxConnectionsPerUser: z.number().int().positive().optional(),
            maxFrameBytes: z.number().int().positive().optional(),
            maxSessionSeconds: z.number().int().positive().optional(),
            maxBufferedAudioBytes: z.number().int().positive().optional(),
            maxBufferedAudioBytesTotal: z.number().int().positive().optional()
          })
          .passthrough()
          .prefault({}),
        // Azure Speech runs in the browser via the Speech SDK, but the
        // subscription KEY is a server-side secret: the server exchanges it for
        // a short-lived authorization token (see /api/voice/azure/token) so the
        // key never reaches the browser. host/region are the platform-level
        // defaults the client uses when an app sets no host of its own.
        azure: z
          .object({
            enabled: z.boolean().prefault(false),
            host: z.string().prefault(''),
            region: z.string().prefault(''),
            // Server-side secret. Supports plaintext, ${ENV_VAR} placeholders,
            // and ENC[...] encrypted values (decrypted by configCache on load).
            subscriptionKey: z.string().prefault('')
          })
          .passthrough()
          .prefault({})
      })
      .passthrough()
      .prefault({}),
    /**
     * Sign-in for iHub in a frame of another site (iFinder, a portal). Identity providers such as
     * Microsoft Entra ID refuse to be framed, so the sign-in runs in a popup and the frame gets a
     * partitioned `HttpOnly` cookie (`utils/embedAuth.js`). `enabled` switches it on (Admin →
     * Integrations → iHub in another site); `allowedHostOrigins` lists the origins of the sites that
     * may frame iHub, for example `https://ifinder.example.com`. Off, absent or with an empty list,
     * nothing changes. While it is on, the app pages carry
     * `Content-Security-Policy: frame-ancestors 'self' <origins>`, so no other site can frame iHub.
     */
    embedAuth: z
      .object({
        enabled: z.boolean().optional(),
        allowedHostOrigins: z.array(z.string()).optional(),
        /**
         * The host theme bridge (iHub inside iFinder takes iFinder's colours): `follow` takes the
         * colours a host from `allowedHostOrigins` sends, `ignore` keeps iHub's own. Absent means
         * `follow`, so no migration adds it.
         */
        hostTheme: z.enum(['follow', 'ignore']).optional(),
        /** Extra font names a host may ask for, besides Lato, Inter, Arial and Helvetica. */
        hostThemeFonts: z
          .array(
            z
              .string()
              .trim()
              .regex(/^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}$/)
          )
          .max(20)
          .optional()
      })
      .passthrough()
      .optional(),
    /**
     * Tool approval defaults (#2945): whether a person approves a model's tool
     * call before it runs. `defaults.internal` / `defaults.external` apply to
     * tools of that data flow, `defaults.default` to the rest. Modes:
     * `never` (run), `writes` (ask unless the call only reads), `always`.
     * Absent means `never`: approval is opt-in. Installations, tools, actions
     * and apps can only tighten this (`utils/toolApproval.js`).
     */
    toolApproval: z
      .object({
        defaults: z
          .object({
            default: z.enum(APPROVAL_MODES).optional(),
            internal: z.enum(APPROVAL_MODES).optional(),
            external: z.enum(APPROVAL_MODES).optional()
          })
          .optional(),
        /**
         * Rules by pattern (#3195): `deny`, `ask` and `allow` lists of tool
         * patterns (`mcp:*:delete_*`, see `shared/toolRules.js`). Deny wins,
         * then ask, then allow, then the modes above.
         */
        rules: z
          .object({
            deny: z.array(z.string()).optional(),
            ask: z.array(z.string()).optional(),
            allow: z.array(z.string()).optional()
          })
          .superRefine((value, ctx) => {
            const problem = toolRulesProblem(value, 'toolApproval.rules');
            if (problem) ctx.addIssue({ code: 'custom', message: problem });
          })
          .optional(),
        /**
         * Tool hooks (#3195): an HTTP call before (`preTool`) or after
         * (`postTool`) a matching tool runs, which can allow, deny or ask,
         * or replace a result. Signed with the secret of `credentialRef`.
         */
        hooks: z
          .array(
            z
              .object({
                id: z.string(),
                event: z.enum(TOOL_HOOK_EVENTS),
                match: z.string().optional(),
                url: z.string(),
                timeoutMs: z.number().int().optional(),
                failMode: z.enum(TOOL_HOOK_FAIL_MODES).optional(),
                credentialRef: z.string().nullable().optional(),
                enabled: z.boolean().optional()
              })
              .strict()
          )
          .superRefine((value, ctx) => {
            const problem = toolHooksProblem(value, 'toolApproval.hooks');
            if (problem) ctx.addIssue({ code: 'custom', message: problem });
          })
          .optional(),
        /**
         * Review before asking (#4485): a model the admin chooses looks at a
         * call a mode would ask about, and lets it run without a card when it
         * is plainly what the person asked for. Off by default; fails closed
         * (`services/tools/toolApprovalReview.js`).
         */
        review: z
          .object({
            enabled: z.boolean().optional(),
            modelId: z.string().nullable().optional(),
            timeoutMs: z.number().int().min(1000).max(60000).optional()
          })
          .strict()
          .optional()
      })
      .optional(),
    /**
     * Links in answers that no source of the chat backs (`shared/sources/answerLinks.js`):
     * `confirm` asks before one opens, `text` shows it as text with its address, `allow`
     * opens it like any link. Exports and mails always show such links as text.
     */
    answers: z
      .object({
        unverifiedLinks: z.enum(UNVERIFIED_LINK_MODES).optional()
      })
      .passthrough()
      .optional()
  })
  .passthrough();
