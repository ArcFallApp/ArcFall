use std::path::PathBuf;

/// Embeds the app: `ARCFALL_APP_EXE` (default: the workspace's release app.exe), zstd-compressed,
/// as `$OUT_DIR/app.exe.zst`. A debug build without it embeds an empty blob so the installer can be
/// developed and tested; a release build without it is an error.
fn embed_app_exe() {
    println!("cargo:rerun-if-env-changed=ARCFALL_APP_EXE");
    let src = std::env::var("ARCFALL_APP_EXE")
        .unwrap_or_else(|_| "../../target/release/app.exe".to_string());
    println!("cargo:rerun-if-changed={src}");
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("app.exe.zst");
    let release = std::env::var("PROFILE").as_deref() == Ok("release");
    let blob = match std::fs::read(&src) {
        Ok(bytes) => zstd::encode_all(&bytes[..], if release { 19 } else { 3 })
            .expect("could not compress app.exe"),
        Err(e) if !release => {
            println!(
                "cargo:warning=no app.exe to embed ({src}: {e}); the installer payload is empty"
            );
            Vec::new()
        }
        Err(e) => panic!(
            "cannot embed the app: {src}: {e}. Build the app first (npm run build:setup does), \
             or point ARCFALL_APP_EXE at app.exe."
        ),
    };
    std::fs::write(&out, blob).expect("could not write app.exe.zst");
}

fn main() {
    embed_app_exe();
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
