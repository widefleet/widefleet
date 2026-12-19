---
title: Maintain a Compose installation
description: Back up and restore your Widefleet server, install updates, rotate encryption keys and recover administrator access.
lastModified: 2026-12-17
---

Run these commands from the Widefleet checkout you used to
[install with Docker Compose](/self-hosting/installation). Use the same
Compose project name and point `WF_ENV` at your private settings file.

```sh
export WF_ENV="$HOME/widefleet.env"
```

| I want to…                                     | Start here                                                    |
| ---------------------------------------------- | ------------------------------------------------------------- |
| Move to another server or prepare for recovery | [Back up and restore](#back-up-and-restore)                   |
| Install a new version                          | [Update Widefleet](#update-widefleet)                         |
| Sign in after a provider change                | [Recover administrator access](#recover-administrator-access) |
| Replace an encryption key                      | [Rotate encryption keys](#rotate-encryption-keys)             |

## Back up and restore

Keep an encrypted backup off the server. Take the following snapshots during
the same maintenance window so the database, files and encryption keys match.

1. Pause incoming traffic and new deployments. Let current jobs finish.
2. Stop the services with `docker compose --env-file release-images.env --env-file "$WF_ENV" stop`. Keep the volumes.
3. Save `PLATFORM_DATA_DIRECTORY` and the `platform-state`, `edge-config`, `runtime-config`, `runtime-state` and optional `acme` volumes with their ownership and permissions. Include the private environment file, external keys, certificate files, Compose overrides, project name, release tag and image manifest.
4. For external services, snapshot PostgreSQL and all configured buckets or containers. The database needs its matching encryption keys. Runtime storage holds the app secret values and their keys; the database holds only their names.
5. Copy the backup off the host, then run `docker compose --env-file release-images.env --env-file "$WF_ENV" start`. Check a database record and its associated file before reopening traffic.

To restore, stop the original installation first. Restore the complete set
with the same release, paths, volume names and ownership. On a replacement
host, [start the services](/self-hosting/installation#start-services) and bring up any optional logging
services. Keep access private while you check sign-in, `widefleet runtime status`
and a saved note and photo. Test this procedure before relying on your backup.

## Update Widefleet

Read the [release notes](https://github.com/widefleet/widefleet/releases) for
any steps required **before switching versions**. Let deployments finish and
take a [backup](#back-up-and-restore). Plan for a brief
pause in app traffic while Compose replaces the runtime.

Check out the target tag and [verify its image manifest](/self-hosting/installation#pull-the-release-images).
Point `WF_ENV` at your existing private file. Keep your data directory,
storage names, credentials and Compose project name.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" pull
docker compose --env-file release-images.env --env-file "$WF_ENV" up -d control-plane proxy
docker compose --env-file release-images.env --env-file "$WF_ENV" ps --all
```

With the matching CLI, run `widefleet runtime status`. Check the version
and open a published app. If you need to return to the previous version,
restore its matching backup and images together. This restores data to the time of the backup.

Update the control plane, agent and runtime to the same release. Once an app's
secrets are kept by the runtime, an earlier agent or runtime cannot deploy that
app. Its published version keeps serving. Deployments work again after you
update both or restore the matching backup.

Update the CLI as well. An earlier CLI sends secret values unencrypted, and the
control plane refuses them once the runtime accepts encrypted values:
`widefleet secret put` and `widefleet catalog templates install --secret-file`
then fail until the CLI is updated.

## Recover administrator access

If you cannot sign in, replace `admin@example.com` with an existing owner or administrator email and run this command on the host.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" exec control-plane node tools/recover.ts admin@example.com
```

Open the one-use link privately. You have ten minutes to correct the settings in the browser. Test company sign-in in a separate browser profile. The recovery session cannot authorize a CLI login.

## Rotate encryption keys

Widefleet encrypts provider secrets using a keyring stored in
`platform-state/encryption.keys`. To manage it yourself, set
`PLATFORM_ENCRYPTION_KEYS` in the deployment environment to a JWK Set, active key
first, including every key from `encryption.keys`.

```json
{ "keys": [{ "kty": "oct", "kid": "2026-12", "k": "BASE64URL_32_BYTES" }] }
```

Generate a key with `openssl rand -base64 32 | tr '+/' '-_' | tr -d '='`. To rotate,
put a new key first in `PLATFORM_ENCRYPTION_KEYS`, keep the previous ones, recreate
the control plane and re-encrypt the stored values.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" up -d control-plane
docker compose --env-file release-images.env --env-file "$WF_ENV" exec control-plane node tools/secret-encryption.ts reencrypt
```

Check `activeKeyVersion` and the counts in `keyVersions`. Keep every key that a stored value or backup still needs.
Restore the database together with its keyring.

## Check service logs

Choose the log that matches the problem.

| Symptom                            | Where to look                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------- |
| Setup stalls or a service restarts | Use the Compose command below. Start with the first service that failed.                          |
| A deployment fails                 | Open the deployment in Widefleet and [inspect its events](/guides/deployments#inspect-a-failure). |
| An app returns an error            | [Query app logs](/self-hosting/runtime-logs) if you enabled logging.                              |
| Company sign-in fails              | [Recover administrator access](#recover-administrator-access) on the host.                        |

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" logs --since=15m initialize runtime control-plane proxy
```

Keep the output private. It can contain application data and sign-in codes.
