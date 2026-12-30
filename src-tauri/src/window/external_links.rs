//! External links. Every `window.open(...)` from a webview is denied in-app; the URL is opened in the system
//! browser only if `external_link_policy::assert_allowed_external_url` accepts it (https + the
//! trusted-domain allowlist), otherwise it is logged and dropped.

use crate::security::external_link_policy::{
    assert_allowed_external_url, is_app_project_url, is_app_release_notes_url, is_install_guide_url,
    load_trusted_external_domains,
};
use once_cell::sync::Lazy;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt;

/// The trusted-domain allowlist, built once.
static TRUSTED_EXTERNAL_DOMAINS: Lazy<Vec<String>> = Lazy::new(load_trusted_external_domains);

/// `true` when the URL passed the policy and was handed to the system browser (an opener failure
/// is only logged).
pub fn open_external_with_policy<R: Runtime>(app: &AppHandle<R>, url: &str, source: &str) -> bool {
    let verdict = match assert_allowed_external_url(url, &TRUSTED_EXTERNAL_DOMAINS) {
        // Open the parsed (canonical) form, not the raw string.
        Err(_) if is_install_guide_url(url) || is_app_release_notes_url(url) || is_app_project_url(url) => {
            Ok(url::Url::parse(url).map(String::from).unwrap_or_default())
        }
        other => other,
    };
    match verdict {
        Ok(safe_url) => {
            if let Err(err) = app.opener().open_url(&safe_url, None::<&str>) {
                log::warn!("openExternal failed: source={source} url={safe_url} reason={err}");
            }
            true
        }
        Err(reason) => {
            log::warn!("Blocked external URL: source={source} url={url} reason={reason}");
            false
        }
    }
}

/// The `on_new_window` handler shared by the main and log windows: always `{ action: "deny" }`.
pub fn deny_and_open_externally<R: Runtime>(app: &AppHandle<R>, url: &str, source: &str) -> NewWindowResponse<R> {
    open_external_with_policy(app, url, source);
    NewWindowResponse::Deny
}

/// Whether `url` is one of ArcFall's own pages (the bundled app, or `dev` — the dev server, given
/// only in a debug build). Anything else must not replace the app inside its window.
pub fn is_app_page(url: &url::Url, dev: Option<&url::Url>) -> bool {
    match url.scheme() {
        "about" => url.path() == "blank",
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => url.host_str() == Some("tauri.localhost") || dev.is_some_and(|d| d.origin() == url.origin()),
        _ => false,
    }
}

/// The `on_navigation` handler of the main and log windows: the app's own pages load; any other
/// goes, like a `window.open`, to the system browser when the link policy allows it.
pub fn allow_app_navigation<R: Runtime>(app: &AppHandle<R>, url: &url::Url, source: &str) -> bool {
    let dev = if cfg!(debug_assertions) { app.config().build.dev_url.clone() } else { None };
    if is_app_page(url, dev.as_ref()) {
        return true;
    }
    open_external_with_policy(app, url.as_str(), source);
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(s: &str) -> url::Url {
        url::Url::parse(s).unwrap()
    }

    #[test]
    fn only_the_apps_own_pages_may_load_in_a_window() {
        let dev = u("http://localhost:5173/");
        assert!(is_app_page(&u("http://tauri.localhost/index.html#/log/1"), None));
        assert!(is_app_page(&u("https://tauri.localhost/"), None));
        assert!(is_app_page(&u("tauri://localhost/"), None));
        assert!(is_app_page(&u("about:blank"), None));
        assert!(is_app_page(&u("http://localhost:5173/#/x"), Some(&dev)));
        // A remote page, or the dev server when it is not the app's.
        assert!(!is_app_page(&u("https://www.youtube.com/watch?v=x"), None));
        assert!(!is_app_page(&u("http://tauri.localhost.evil.com/"), None));
        assert!(!is_app_page(&u("http://localhost:5173/"), None));
        assert!(!is_app_page(&u("http://localhost:5174/"), Some(&dev)));
        assert!(!is_app_page(&u("file:///C:/x.html"), None));
    }
}
