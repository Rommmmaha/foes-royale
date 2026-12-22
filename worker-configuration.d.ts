// Bindings available to the Worker (see wrangler.jsonc).
interface Env {
  ARENA: DurableObjectNamespace;
  ASSETS: Fetcher;
  /** Shared secret that unlocks admin full-world snapshots; unset disables admin mode. */
  ADMIN_PASSWORD?: string;
}
