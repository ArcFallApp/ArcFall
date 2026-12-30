// The app.exe this installer carries, embedded zstd-compressed by build.rs.

use std::io;

static APP_EXE_ZST: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/app.exe.zst"));

/// False only in a debug build made without an app.exe to embed.
pub fn is_embedded() -> bool {
    !APP_EXE_ZST.is_empty()
}

pub fn app_exe() -> io::Result<Vec<u8>> {
    decode(APP_EXE_ZST)
}

fn decode(blob: &[u8]) -> io::Result<Vec<u8>> {
    if blob.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "this installer was built without an app.exe (set ARCFALL_APP_EXE)",
        ));
    }
    zstd::decode_all(blob)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_a_zstd_blob() {
        let blob = zstd::encode_all(&b"MZ app"[..], 3).unwrap();
        assert_eq!(decode(&blob).unwrap(), b"MZ app");
    }

    #[test]
    fn empty_blob_is_an_error() {
        assert_eq!(decode(&[]).unwrap_err().kind(), io::ErrorKind::NotFound);
    }

    #[test]
    fn embedded_payload_decodes_when_present() {
        if is_embedded() {
            assert!(app_exe().unwrap().starts_with(b"MZ"));
        }
    }
}
