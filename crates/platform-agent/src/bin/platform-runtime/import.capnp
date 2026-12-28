using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
 services = [
 (name = "import", worker = (
  modules = [(name = "import.js", esModule = embed "import.js")],
  compatibilityDate = "2026-10-01",
  bindings = [@bindings@],
 )),
 @storage@
 ],
 sockets = [(name = "operator", http = (), service = "import")],
);
