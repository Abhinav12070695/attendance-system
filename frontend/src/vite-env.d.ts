/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** API base URL. Default "/api" (same origin). Example: https://api.example.com/api */
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
