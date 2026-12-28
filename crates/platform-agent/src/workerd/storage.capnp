 (name = "d1", worker = (
  modules = [(name = "route-d1.js", esModule = embed "route-d1.js"), (name = "d1.js", bundled = "/workerd/d1.js")],
  compatibilityDate = "2026-10-01",
  bindings = [(name = "DATABASE", durableObjectNamespace = "D1Database")],
  durableObjectNamespaces = [(className = "D1Database", uniqueKey = "D1Database", enableSql = true)],
  durableObjectStorage = (localDisk = "do-storage"),
 )),
 (name = "paths", worker = (
  modules = [(name = "paths.js", esModule = embed "paths.js")], compatibilityDate = "2026-10-01",
  bindings = [(name = "RAW", service = "r2-blobs")],
 )),
 (name = "r2", worker = (
  modules = [(name = "route-r2.js", esModule = embed "route-r2.js"), (name = "r2.js", bundled = "/workerd/r2.js")], compatibilityDate = "2026-10-01",
  bindings = [(name = "BLOBS", service = "paths")],
 )),
 (name = "kv", worker = (
  modules = [(name = "route-kv.js", esModule = embed "route-kv.js"), (name = "kv.js", bundled = "/workerd/kv.js")], compatibilityDate = "2026-10-01",
  bindings = [(name = "SHARD", durableObjectNamespace = "KVNamespace"), (name = "BLOBS", service = "kv-blobs")],
  durableObjectNamespaces = [(className = "KVNamespace", uniqueKey = "KVNamespace", enableSql = true)],
  durableObjectStorage = (localDisk = "do-storage"),
 )),
 (name = "r2-blobs", bucket = (path = "r2")),
 (name = "kv-blobs", bucket = (path = "kv")),
 (name = "do-storage", disk = (writable = true, allowDotfiles = true)),
