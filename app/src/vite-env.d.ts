/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Which implementation of src/lib/api to use: 'mock' (default) or 'chain'. */
  readonly VITE_API?: 'mock' | 'chain'
  /** The public source repository, linked from the footer when set. */
  readonly VITE_REPO_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
