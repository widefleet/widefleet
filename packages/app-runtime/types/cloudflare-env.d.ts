// `env` from cloudflare:workers, and every Worker typed with Cloudflare.Env, gets them.
declare global {
  namespace Cloudflare {
    interface Env extends WidefleetEnv {}
  }
}

export {};
