use std::io;
use std::time::Duration;

use rmux_ipc::{is_peer_disconnect, LocalStream};
use rustix::net::{recv, RecvFlags};
use tokio::io::Interest;

/// Observe disconnects without consuming the next request's bytes.
pub(super) async fn wait_for_peer_close(stream: &LocalStream) -> io::Result<()> {
    loop {
        // A drained socket's EAGAIN must clear Tokio's cached read readiness.
        let peek = stream
            .async_io(Interest::READABLE, || {
                Ok(recv(stream, &mut [0_u8; 1], RecvFlags::PEEK)?.1)
            })
            .await;
        match peek {
            Ok(0) => return Ok(()),
            Ok(_) => {
                // EOF can be signalled while unread protocol bytes still precede it.
                let ready = stream.ready(Interest::READABLE | Interest::ERROR).await?;
                if ready.is_read_closed() || ready.is_error() {
                    return Ok(());
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            Err(error) if is_peer_disconnect(&error) => return Ok(()),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::Shutdown;
    use std::os::unix::net::UnixStream;
    use tokio::io::AsyncReadExt;

    #[tokio::test]
    async fn drained_socket_parks_until_peer_close_without_consuming_bytes() -> io::Result<()> {
        let (mut client, server) = UnixStream::pair()?;
        server.set_nonblocking(true)?;
        let mut server = LocalStream::from_std(server)?;
        client.write_all(b"a")?;
        assert_eq!(server.read_u8().await?, b'a');

        // A spinning watcher can starve the whole runtime, but not this peer's read timeout.
        client.set_read_timeout(Some(Duration::from_secs(5)))?;
        let peer = std::thread::spawn(move || -> io::Result<UnixStream> {
            let mut ack = [0];
            client.read_exact(&mut ack)?;
            assert_eq!(ack, *b"!");
            client.write_all(b"b")?;
            client.shutdown(Shutdown::Write)?;
            Ok(client)
        });

        {
            let wait = wait_for_peer_close(&server);
            tokio::pin!(wait);
            tokio::select! {
                biased;
                _ = &mut wait => return Err(io::Error::other("peer closed before acknowledgement")),
                result = server.writable() => result?,
            }
            assert_eq!(server.try_write(b"!")?, 1);
            tokio::time::timeout(Duration::from_secs(5), wait).await??;
        }
        let _client = peer.join().expect("peer thread")?;
        assert_eq!(server.read_u8().await?, b'b');
        Ok(())
    }
}
