use super::*;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::mpsc,
    thread,
};

fn request(listener: &TcpListener) -> std::io::Result<(TcpStream, String)> {
    let (mut stream, _) = listener.accept()?;
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut reader = BufReader::new(&mut stream);
    let mut start = String::new();
    reader.read_line(&mut start)?;
    let mut length = 0;
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header)? == 0 || header == "\r\n" {
            break;
        }
        if let Some(value) = header.to_ascii_lowercase().strip_prefix("content-length:") {
            length = value.trim().parse().map_err(std::io::Error::other)?;
        }
    }
    reader.read_exact(&mut vec![0; length])?;
    Ok((stream, start))
}

fn job() -> Result<Job> {
    Ok(serde_json::from_value(value!({
        "organizationId": uuid::Uuid::new_v4(), "id": uuid::Uuid::new_v4(),
        "kind": "migrations", "attempt": 1, "leaseToken": uuid::Uuid::new_v4(),
        "leaseUntil": "2099-01-01T00:00:00Z"
    }))?)
}

#[tokio::test]
async fn failed_heartbeat_waits_for_the_running_migration() -> Result<()> {
    let (started_tx, started_rx) = mpsc::channel();
    let (finish_tx, finish_rx) = tokio::sync::oneshot::channel();

    let listener = TcpListener::bind("127.0.0.1:0")?;
    let api = Api::new(&format!("http://{}", listener.local_addr()?))?;
    let heartbeat_server = thread::spawn(move || -> std::io::Result<()> {
        let (mut stream, path) = request(&listener)?;
        assert!(path.contains("/heartbeat"));
        started_rx
            .recv_timeout(Duration::from_secs(5))
            .map_err(std::io::Error::other)?;
        write!(
            stream,
            "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        )
    });
    let job = job()?;
    let cancelled = AtomicBool::new(false);
    let finished = AtomicBool::new(false);
    let operation = async {
        assert!(started_tx.send(()).is_ok());
        assert!(finish_rx.await.is_ok());
        finished.store(true, Ordering::Relaxed);
        Ok(None)
    };
    let supervised = leased_execute(&api, "synthetic-agent-token", &job, &cancelled, operation);
    tokio::pin!(supervised);
    tokio::select! {
        result = &mut supervised => panic!("Job completed before its migration: {result:?}"),
        _ = async {
            while !cancelled.load(Ordering::Relaxed) {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        } => {},
        _ = tokio::time::sleep(Duration::from_secs(5)) => panic!("Heartbeat fixture did not fail"),
    }
    assert!(!finished.load(Ordering::Relaxed));
    assert!(finish_tx.send(()).is_ok());
    let result = supervised.await;
    assert!(
        matches!(result, Err(error) if matches!(error.kind(), platform_core::ErrorKind::Api { status: 503, .. }))
    );
    assert!(finished.load(Ordering::Relaxed));
    heartbeat_server
        .join()
        .map_err(|_| Error::invalid("Heartbeat fixture panicked".into()))??;
    Ok(())
}
