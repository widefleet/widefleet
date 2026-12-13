use crate::config::Configuration;
use platform_core::{Error, Result};
use std::time::Duration;
use tokio::process::Command;

use platform_agent::workerd::VERSION;

pub fn verify(output: &[u8], source: &str) -> Result<()> {
    let actual = String::from_utf8_lossy(output);
    if actual.lines().next() != Some(format!("workerd {VERSION}").as_str()) {
        return Err(Error::invalid(format!(
            "{source} requires workerd {VERSION}, but reported {:?}. Use the matching publisher binary and recreate incompatible fleet containers with the matching runtime image",
            actual.trim()
        )));
    }
    Ok(())
}

pub async fn verify_publisher(configuration: &Configuration) -> Result<()> {
    let output = tokio::time::timeout(
        Duration::from_secs(10),
        Command::new(&configuration.workerd)
            .arg("--version")
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| Error::invalid("Publisher workerd version check timed out".into()))??;
    if !output.status.success() {
        return Err(Error::invalid(format!(
            "Publisher workerd version check failed: {}",
            String::from_utf8_lossy(&output.stderr)
        )));
    }
    verify(&output.stdout, "Publisher binary")
}
