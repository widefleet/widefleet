use super::*;

#[test]
fn hints_only_from_an_older_stable_release() {
    assert_eq!(newer("0.7.22", "0.7.23").as_deref(), Some("0.7.23"));
    assert_eq!(newer("0.7.22", "0.10.0").as_deref(), Some("0.10.0"));
    assert_eq!(newer("0.7.22", "1.0.0").as_deref(), Some("1.0.0"));
    assert_eq!(newer("0.7.23", "0.7.23"), None);
    assert_eq!(newer("0.7.24", "0.7.23"), None);
    assert_eq!(newer("0.7.22-canary.512.g0123456789ab", "0.7.23"), None);
    assert_eq!(newer("0.7.22", "0.7.23-canary.1.g0123456789ab"), None);
    assert_eq!(newer("0.7.22", "not a version"), None);
}

#[test]
fn checks_the_registry_again_after_an_hour() {
    let cache = Cache {
        checked_at: 1_000_000,
        latest: Some("0.7.23".into()),
    };
    assert!(fresh(&cache, 1_000_000));
    assert!(fresh(&cache, 1_000_000 + CHECK_INTERVAL.as_secs() - 1));
    assert!(!fresh(&cache, 1_000_000 + CHECK_INTERVAL.as_secs()));
    // A clock moved backwards keeps the cached answer instead of failing.
    assert!(fresh(&cache, 0));
}
