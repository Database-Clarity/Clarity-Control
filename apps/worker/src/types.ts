export interface Env {
  REPORTS_DB?: import('./reports.js').ReportsDatabase;
  REPORTS_FILES_DB?: import('./reports.js').ReportsDatabase;
  TURNSTILE_SECRET?: string;
  /** Local development only; never set on the production Worker/widget. */
  REPORTS_ALLOW_LOCALHOST?: string;
  SITE_ORIGIN: string;
  /** Extra allowed site origins, comma-separated (CORS and sign-in return); `SITE_ORIGIN` is always allowed. */
  SITE_ORIGINS?: string;
  SITE_URL: string;
  GITHUB_OWNER: string;
  GITHUB_REPO: string;
  DATA_BRANCH: string;
  LIVE_BRANCH: string;
  GENERATOR_OWNER: string;
  GENERATOR_REPO: string;
  GENERATOR_BRANCH: string;
  GITHUB_APP_ID: string;
  GITHUB_APP_SLUG: string;
  GITHUB_INSTALLATION_ID: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GITHUB_PRIVATE_KEY: string;
  /** Derives the ids and encryption keys of stored rows only; replacing it loses those rows. */
  SESSION_SECRET: string;
  /** Signs sessions, OAuth state, and save parts only; replacing it signs everyone out. */
  SIGN_IN_SECRET: string;
  /** AI provider key encryption (AI spec section 4); AI routes answer 503 without it. */
  AI_KEY_SECRET?: string;
  /** Enable-time Ed25519 PKCS8 PEM secret; absent during the write-disabled rollout. */
  PUBLISH_SIGNING_KEY?: string;
  /** Set to '1' only after the target's scoped publisher and Review contract are ready. */
  TRANSLATION_PUBLISH?: string;
  OAUTH_CALLBACK_URL: string;
  /** Registered callbacks of this Worker's other addresses, comma-separated (src/auth.ts). */
  OAUTH_CALLBACK_URLS?: string;
  /** This Worker's other addresses, without sign-in: comma-separated hosts (src/ai.ts). */
  API_HOSTS?: string;
  COMPENDIUM_OWNER?: string;
  COMPENDIUM_REPO?: string;
  COMPENDIUM_REF?: string;
  COMPENDIUM_WORKFLOW?: string;
  /** Enable only after the updated marks readers have been deployed. */
  COMPENDIUM_DECISION_WRITES?: string;
  SETTINGS_DB?: import('./settings.js').SettingsDatabase;
}

export interface Identity {
  id: number;
  login: string;
}

export interface Context {
  waitUntil(promise: Promise<unknown>): void;
}
