//! Names and registry paths both the app and the installer must agree on.

pub const PRODUCT_NAME: &str = "ArcFall";
pub const APP_EXE: &str = "app.exe";
pub const APP_ID: &str = "com.arcfall.app";
pub const PUBLISHER: &str = "arcfall";
pub const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\ArcFall";
pub const MANU_KEY: &str = r"Software\arcfall\ArcFall";
pub const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
pub const RUN_VALUE: &str = "ArcFall";
/// Under `%APPDATA%`: store.json, logs\, bin\.
pub const DATA_DIR_NAME: &str = ".arcfall";
/// Under `%LOCALAPPDATA%`: the WebView2 cache of the app.
pub const WEBVIEW_CACHE_DIR: &str = "com.arcfall.app";
