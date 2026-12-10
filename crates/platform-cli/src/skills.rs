use platform_core::{Error, Result};
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};

// The contract's appSkillLimits in packages/contracts; the control plane checks
// the skills again with the reason for each problem.
const MAX_FILE_BYTES: u64 = 256 * 1024;
const MAX_TOTAL_BYTES: u64 = 1024 * 1024;

/// Skills explain how to combine an app's methods, so only an app whose API
/// documentation has an entrypoint with methods publishes them, as the control
/// plane decides. The personal connection entrypoint is Widefleet's own.
pub fn published(documentation: &Value) -> bool {
    documentation["entrypoints"]
        .as_array()
        .is_some_and(|entrypoints| {
            entrypoints.iter().any(|entry| {
                entry["name"] != "UserConnection"
                    && entry["methods"]
                        .as_array()
                        .is_some_and(|methods| !methods.is_empty())
            })
        })
}

/// Collects the app's skills from the `skills` directory of the project: one
/// folder per skill with its `SKILL.md`. Hidden files are left out, and so are
/// files Git ignores, so a deploy publishes what a server build of the commit
/// would. Returns `None` when the project has no skills.
pub async fn collect(project: &Path) -> Result<Option<Value>> {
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
    let paths = match tracked(project).await? {
        Some(paths) => paths,
        None => walk(&root)?,
    };
    let mut files = Map::new();
    let mut total = 0;
    for path in paths {
        let relative = path
            .strip_prefix(&root)
            .map_err(|error| Error::invalid(error.to_string()))?;
        if relative
            .components()
            .any(|part| part.as_os_str().to_string_lossy().starts_with('.'))
        {
            continue;
        }
        let metadata = match std::fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            // Deleted but still in Git's index.
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        };
        if !metadata.file_type().is_file() {
            return Err(Error::invalid(format!(
                "Skill files must be regular files, not links: {}",
                path.display()
            )));
        }
        total += metadata.len();
        if metadata.len() > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES {
            return Err(Error::invalid(format!(
                "Skill files are limited to {} KiB each and {} MiB together: {}",
                MAX_FILE_BYTES / 1024,
                MAX_TOTAL_BYTES / 1024 / 1024,
                path.display()
            )));
        }
        let name = relative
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
    Ok((!files.is_empty()).then(|| json!({ "files": files })))
}

// The skill files Git tracks or would add; `None` outside a Git repository or
// without Git. A repository Git cannot read is an error: walking it instead
// would publish files that Git ignores.
async fn tracked(project: &Path) -> Result<Option<Vec<PathBuf>>> {
    let git = |args: &[&str]| {
        let mut command = tokio::process::Command::new("git");
        command
            .current_dir(project)
            .env("GIT_TERMINAL_PROMPT", "0")
            // The message for a directory outside a repository is read below.
            .env("LC_ALL", "C")
            .env("LANGUAGE", "C")
            .args(args);
        command
    };
    let output = match git(&[
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "--",
        "skills",
    ])
    .output()
    .await
    {
        Ok(output) => output,
        // Without Git, only a project outside a repository can be walked.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return if project
                .ancestors()
                .any(|directory| directory.join(".git").exists())
            {
                Err(Error::invalid(
                    "Install Git to deploy skills from a Git repository, so files it ignores stay out"
                        .into(),
                ))
            } else {
                Ok(None)
            };
        }
        Err(error) => return Err(error.into()),
    };
    if !output.status.success() {
        // Git searched the parent directories and found no repository. A repository
        // named by the environment that Git cannot open is an error instead.
        if std::env::var_os("GIT_DIR").is_none()
            && String::from_utf8_lossy(&output.stderr).contains("not a git repository (or any")
        {
            return Ok(None);
        }
        return Err(Error::invalid(format!(
            "Could not list the skill files Git tracks: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    let mut paths: Vec<PathBuf> = output
        .stdout
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
        .map(|path| project.join(String::from_utf8_lossy(path).as_ref()))
        .collect();
    paths.sort();
    paths.dedup();
    Ok(Some(paths))
}

fn walk(root: &Path) -> Result<Vec<PathBuf>> {
    let mut paths = Vec::new();
    let mut pending = vec![root.to_owned()];
    while let Some(directory) = pending.pop() {
        for item in std::fs::read_dir(directory)? {
            let item = item?;
            if item.file_type()?.is_dir() {
                pending.push(item.path());
            } else {
                paths.push(item.path());
            }
        }
    }
    Ok(paths)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn collects_skill_files_without_hidden_files() -> Result<()> {
        let project = tempfile::tempdir()?;
        assert!(collect(project.path()).await?.is_none());
        let skill = project.path().join("skills/triage");
        std::fs::create_dir_all(skill.join("references"))?;
        std::fs::write(
            skill.join("SKILL.md"),
            "---\nname: triage\ndescription: Triage.\n---\n",
        )?;
        std::fs::write(skill.join("references/states.md"), "States")?;
        std::fs::write(skill.join(".DS_Store"), [0xff])?;
        assert_eq!(
            collect(project.path()).await?,
            Some(json!({ "files": {
                "triage/SKILL.md": "---\nname: triage\ndescription: Triage.\n---\n",
                "triage/references/states.md": "States",
            }}))
        );
        Ok(())
    }

    #[tokio::test]
    async fn rejects_binary_skill_files() -> Result<()> {
        let project = tempfile::tempdir()?;
        let skill = project.path().join("skills/triage");
        std::fs::create_dir_all(&skill)?;
        std::fs::write(skill.join("logo.png"), [0xff, 0xfe])?;
        assert!(collect(project.path()).await.is_err());
        Ok(())
    }

    #[tokio::test]
    async fn leaves_out_files_git_ignores() -> Result<()> {
        let project = tempfile::tempdir()?;
        let status = std::process::Command::new("git")
            .current_dir(project.path())
            .args(["init", "--quiet"])
            .status()?;
        assert!(status.success());
        let skill = project.path().join("skills/triage");
        std::fs::create_dir_all(skill.join("references"))?;
        std::fs::write(project.path().join(".gitignore"), "local-*.json\n")?;
        std::fs::write(
            skill.join("SKILL.md"),
            "---\nname: triage\ndescription: Triage.\n---\n",
        )?;
        std::fs::write(skill.join("references/local-response.json"), "{}")?;
        assert_eq!(
            collect(project.path()).await?,
            Some(json!({ "files": {
                "triage/SKILL.md": "---\nname: triage\ndescription: Triage.\n---\n",
            }}))
        );
        Ok(())
    }
}
