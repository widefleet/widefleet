use platform_core::{Error, Result};
use std::{fs, path::Path};

// The bindings Widefleet adds to every deployed app, as this CLI's runtime release types them,
// and the Cloudflare.Env extension that gives them to `env`. The starters ship the same file.
const DECLARATION: &str = concat!(
    include_str!("../../../packages/app-runtime/types/widefleet-bindings.d.ts"),
    "\n",
    include_str!("../../../packages/app-runtime/types/cloudflare-env.d.ts"),
);

/// Writes src/widefleet-env.d.ts in the app project in the current directory.
pub fn run() -> Result<()> {
    let source = Path::new("src");
    if !source.is_dir() {
        return Err(Error::invalid(
            "There is no src directory here. Run widefleet types in an app project.".into(),
        ));
    }
    let path = source.join("widefleet-env.d.ts");
    if fs::read_to_string(&path).is_ok_and(|current| current == DECLARATION) {
        println!("{} is up to date.", path.display());
        return Ok(());
    }
    fs::write(&path, DECLARATION)?;
    println!("Wrote {}.", path.display());
    Ok(())
}
