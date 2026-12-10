use platform_core::{Error, Result};
use serde_json::{Map, Value, json};
use std::path::Path;

// The contract's appSkillLimits in packages/contracts; the control plane checks
// the skills again with the reason for each problem.
const MAX_FILE_BYTES: u64 = 256 * 1024;
const MAX_TOTAL_BYTES: u64 = 1024 * 1024;

/// Collects the app's skills from the `skills` directory of the project: one
/// folder per skill with its `SKILL.md`. Hidden files are left out. Returns
/// `None` when the project has no skills.
pub fn collect(project: &Path) -> Result<Option<Value>> {
    let root = project.join("skills");
    let kind = match std::fs::symlink_metadata(&root) {
        Ok(metadata) => metadata.file_type(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if !kind.is_dir() {
        return Err(Error::invalid(
            "skills must be a directory with one folder per skill".into(),
        ));
    }
    let mut files = Map::new();
    let mut total = 0;
    let mut pending = vec![root.clone()];
    while let Some(directory) = pending.pop() {
        for item in std::fs::read_dir(directory)? {
            let item = item?;
            if item.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let kind = item.file_type()?;
            let path = item.path();
            if kind.is_dir() {
                pending.push(path);
                continue;
            }
            if !kind.is_file() {
                return Err(Error::invalid(format!(
                    "Skill files must be regular files, not links: {}",
                    path.display()
                )));
            }
            let size = item.metadata()?.len();
            total += size;
            if size > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES {
                return Err(Error::invalid(format!(
                    "Skill files are limited to {} KiB each and {} MiB together: {}",
                    MAX_FILE_BYTES / 1024,
                    MAX_TOTAL_BYTES / 1024 / 1024,
                    path.display()
                )));
            }
            let name = path
                .strip_prefix(&root)
                .map_err(|error| Error::invalid(error.to_string()))?
                .to_str()
                .ok_or_else(|| Error::invalid("Skill paths must be UTF-8".into()))?
                .replace('\\', "/");
            let text = String::from_utf8(std::fs::read(&path)?).map_err(|_| {
                Error::invalid(format!(
                    "Skill files must be UTF-8 text: {}",
                    path.display()
                ))
            })?;
            files.insert(name, Value::String(text));
        }
    }
    Ok((!files.is_empty()).then(|| json!({ "files": files })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_skill_files_without_hidden_files() -> Result<()> {
        let project = tempfile::tempdir()?;
        assert!(collect(project.path())?.is_none());
        let skill = project.path().join("skills/triage");
        std::fs::create_dir_all(skill.join("references"))?;
        std::fs::write(
            skill.join("SKILL.md"),
            "---\nname: triage\ndescription: Triage.\n---\n",
        )?;
        std::fs::write(skill.join("references/states.md"), "States")?;
        std::fs::write(skill.join(".DS_Store"), [0xff])?;
        assert_eq!(
            collect(project.path())?,
            Some(json!({ "files": {
                "triage/SKILL.md": "---\nname: triage\ndescription: Triage.\n---\n",
                "triage/references/states.md": "States",
            }}))
        );
        Ok(())
    }

    #[test]
    fn rejects_binary_skill_files() -> Result<()> {
        let project = tempfile::tempdir()?;
        let skill = project.path().join("skills/triage");
        std::fs::create_dir_all(&skill)?;
        std::fs::write(skill.join("logo.png"), [0xff, 0xfe])?;
        assert!(collect(project.path()).is_err());
        Ok(())
    }
}
