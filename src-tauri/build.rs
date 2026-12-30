fn main() {
  // tauri-build embeds icons/icon.ico into the exe but only re-runs when tauri.conf.json or
  // capabilities change, so a new icon set would otherwise ship with the old embedded icon.
  println!("cargo:rerun-if-changed=icons");
  tauri_build::build()
}
