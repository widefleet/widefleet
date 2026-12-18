//! Seals an app secret to the runtime's public key before it leaves this
//! machine, so the control plane stores and forwards a value it cannot open.
//!
//! The runtime opens a compact JWE (RFC 7516): ECDH-ES over X25519 (RFC 8037)
//! with the Concat KDF of RFC 7518 section 4.6 and A256GCM. `kid` names the
//! runtime key and `ctx` the app and secret the value belongs to.

use aws_lc_rs::{aead, agreement, digest, rand::SystemRandom};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use platform_core::{Error, Result};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

const CONTENT_ENCRYPTION: &str = "A256GCM";

/// The runtime's public key as the secret status of an app returns it.
#[derive(Deserialize)]
pub struct RecipientKey {
    kty: String,
    crv: String,
    kid: String,
    x: String,
}

fn failure(_: aws_lc_rs::error::Unspecified) -> Error {
    Error::invalid("The secret could not be sealed for the app runtime".into())
}

/// The content key both sides derive from the shared secret: one SHA-256
/// round over the counter, the secret and the algorithm with empty party
/// information.
fn content_key(shared: &[u8]) -> Vec<u8> {
    let mut input = Vec::new();
    input.extend_from_slice(&1u32.to_be_bytes());
    input.extend_from_slice(shared);
    input.extend_from_slice(&(CONTENT_ENCRYPTION.len() as u32).to_be_bytes());
    input.extend_from_slice(CONTENT_ENCRYPTION.as_bytes());
    input.extend_from_slice(&0u32.to_be_bytes());
    input.extend_from_slice(&0u32.to_be_bytes());
    input.extend_from_slice(&256u32.to_be_bytes());
    digest::digest(&digest::SHA256, &input).as_ref().to_vec()
}

/// What a sealed value names so that it opens for no other app or secret.
/// The control plane and the runtime compare it with their own spelling.
pub fn context(app: Uuid, name: &str) -> Result<String> {
    Ok(serde_json::to_string(&[app.to_string().as_str(), name])?)
}

pub fn seal(key: &RecipientKey, context: &str, value: &[u8]) -> Result<String> {
    if key.kty != "OKP" || key.crv != "X25519" {
        return Err(Error::invalid(
            "Update the CLI to seal secrets for this app runtime".into(),
        ));
    }
    let recipient = URL_SAFE_NO_PAD
        .decode(&key.x)
        .map_err(|_| Error::invalid("The app runtime's key is malformed".into()))?;
    let ephemeral =
        agreement::EphemeralPrivateKey::generate(&agreement::X25519, &SystemRandom::new())
            .map_err(failure)?;
    let header = URL_SAFE_NO_PAD.encode(
        json!({
            "alg": "ECDH-ES",
            "enc": CONTENT_ENCRYPTION,
            "kid": key.kid,
            "ctx": context,
            "epk": {
                "kty": "OKP",
                "crv": "X25519",
                "x": URL_SAFE_NO_PAD.encode(ephemeral.compute_public_key().map_err(failure)?),
            },
        })
        .to_string(),
    );
    let content_key = agreement::agree_ephemeral(
        ephemeral,
        agreement::UnparsedPublicKey::new(&agreement::X25519, recipient),
        aws_lc_rs::error::Unspecified,
        |shared| Ok(content_key(shared)),
    )
    .map_err(failure)?;
    let mut sealed = value.to_vec();
    // The protected header is authenticated as additional data.
    let (nonce, tag) = aead::RandomizedNonceKey::new(&aead::AES_256_GCM, &content_key)
        .and_then(|key| {
            key.seal_in_place_separate_tag(aead::Aad::from(header.as_bytes()), &mut sealed)
        })
        .map_err(failure)?;
    // ECDH-ES in direct mode has no encrypted key, so that part stays empty.
    Ok(format!(
        "{header}..{}.{}.{}",
        URL_SAFE_NO_PAD.encode(nonce.as_ref()),
        URL_SAFE_NO_PAD.encode(&sealed),
        URL_SAFE_NO_PAD.encode(tag.as_ref()),
    ))
}

#[cfg(test)]
mod tests {
    use super::{RecipientKey, content_key, context, seal};
    use aws_lc_rs::{aead, agreement};
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use platform_core::{Error, Result};
    use serde_json::Value;
    use uuid::Uuid;

    fn crypto(_: aws_lc_rs::error::Unspecified) -> Error {
        Error::invalid("Test cryptography failed".into())
    }

    fn part(value: &str) -> Result<Vec<u8>> {
        URL_SAFE_NO_PAD
            .decode(value)
            .map_err(|error| Error::invalid(error.to_string()))
    }

    #[test]
    fn only_the_recipient_opens_a_sealed_value_for_its_context() -> Result<()> {
        let runtime = agreement::PrivateKey::generate(&agreement::X25519).map_err(crypto)?;
        let key = RecipientKey {
            kty: "OKP".into(),
            crv: "X25519".into(),
            kid: "test:app-secret-delivery".into(),
            x: URL_SAFE_NO_PAD.encode(runtime.compute_public_key().map_err(crypto)?),
        };
        let app = Uuid::from_u128(1);
        let context = context(app, "TOKEN")?;
        assert_eq!(
            context,
            r#"["00000000-0000-0000-0000-000000000001","TOKEN"]"#
        );

        let sealed = seal(&key, &context, b"synthetic-value")?;
        assert!(!sealed.contains("synthetic"));
        let parts: Vec<&str> = sealed.split('.').collect();
        let [header, encrypted_key, nonce, ciphertext, tag] = parts.as_slice() else {
            return Err(Error::invalid("Expected five JWE parts".into()));
        };
        assert!(encrypted_key.is_empty());
        let protected: Value = serde_json::from_slice(&part(header)?)?;
        assert_eq!(protected["alg"], "ECDH-ES");
        assert_eq!(protected["enc"], "A256GCM");
        assert_eq!(protected["kid"], "test:app-secret-delivery");
        assert_eq!(protected["ctx"], context);

        // Open it as the runtime does, with the private half of the key.
        let ephemeral = part(protected["epk"]["x"].as_str().unwrap_or_default())?;
        let content_key = agreement::agree(
            &runtime,
            agreement::UnparsedPublicKey::new(&agreement::X25519, ephemeral),
            aws_lc_rs::error::Unspecified,
            |shared| Ok(content_key(shared)),
        )
        .map_err(crypto)?;
        let opening = aead::LessSafeKey::new(
            aead::UnboundKey::new(&aead::AES_256_GCM, &content_key).map_err(crypto)?,
        );
        let mut in_out = [part(ciphertext)?, part(tag)?].concat();
        let plaintext = opening
            .open_in_place(
                aead::Nonce::try_assume_unique_for_key(&part(nonce)?).map_err(crypto)?,
                aead::Aad::from(header.as_bytes()),
                &mut in_out,
            )
            .map_err(crypto)?;
        assert_eq!(plaintext, b"synthetic-value");

        // Each seal uses a fresh key pair, and a changed header no longer authenticates.
        assert_ne!(sealed, seal(&key, &context, b"synthetic-value")?);
        let mut tampered = [part(ciphertext)?, part(tag)?].concat();
        assert!(
            opening
                .open_in_place(
                    aead::Nonce::try_assume_unique_for_key(&part(nonce)?).map_err(crypto)?,
                    aead::Aad::from(b"other header".as_slice()),
                    &mut tampered,
                )
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn refuses_keys_it_cannot_seal_to() {
        let key = |crv: &str, x: &str| RecipientKey {
            kty: "OKP".into(),
            crv: crv.into(),
            kid: "test".into(),
            x: x.into(),
        };
        assert!(seal(&key("X448", "AAAA"), "context", b"value").is_err());
        assert!(seal(&key("X25519", "not base64!"), "context", b"value").is_err());
        assert!(seal(&key("X25519", "AAAA"), "context", b"value").is_err());
    }
}
