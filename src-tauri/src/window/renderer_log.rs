// Renderer console → `main.log`: every renderer console message is logged as
// `[renderer:<level>] <text> (<window>: <source>)` — level ≥ 2 (warning/error) as warn, the rest as
// info. WebView2 has no console hook, so the bridge (`src/lib/tauriBridge.ts`) forwards console calls
// and uncaught errors to the `log_renderer` command, which formats them here.

/// Longest message written to the log; longer ones are cut, so a runaway renderer loop cannot
/// flood `main.log` with huge lines (the file still rotates at 1 MiB).
pub const MAX_RENDERER_MESSAGE_CHARS: usize = 2000;

/// Maps a console method name to a numeric console level
/// (0 verbose, 1 info, 2 warning, 3 error). Unknown names count as info.
pub fn console_level(method: &str) -> u8 {
    match method {
        "debug" | "trace" => 0,
        "warn" => 2,
        "error" => 3,
        _ => 1,
    }
}

/// Builds the log level and line for one renderer message.
pub fn renderer_log_line(method: &str, message: &str, source: &str, window_label: &str) -> (log::Level, String) {
    let level = console_level(method);
    let text = match message.char_indices().nth(MAX_RENDERER_MESSAGE_CHARS) {
        Some((cut, _)) => format!("{}… [truncated]", &message[..cut]),
        None => message.to_string(),
    };
    let source = if source.trim().is_empty() { "renderer" } else { source };
    let log_level = if level >= 2 { log::Level::Warn } else { log::Level::Info };
    (log_level, format!("[renderer:{level}] {text} ({window_label}: {source})"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn console_methods_map_to_levels() {
        assert_eq!(console_level("debug"), 0);
        assert_eq!(console_level("log"), 1);
        assert_eq!(console_level("info"), 1);
        assert_eq!(console_level("warn"), 2);
        assert_eq!(console_level("error"), 3);
        assert_eq!(console_level("something-else"), 1);
    }

    #[test]
    fn warnings_and_errors_log_as_warn_the_rest_as_info() {
        assert_eq!(renderer_log_line("error", "x", "s", "main").0, log::Level::Warn);
        assert_eq!(renderer_log_line("warn", "x", "s", "main").0, log::Level::Warn);
        assert_eq!(renderer_log_line("log", "x", "s", "main").0, log::Level::Info);
        assert_eq!(renderer_log_line("debug", "x", "s", "main").0, log::Level::Info);
    }

    #[test]
    fn line_carries_level_text_window_and_source() {
        let (_, line) = renderer_log_line("error", "Boom", "http://tauri.localhost/assets/index.js:12", "log-3");
        assert_eq!(line, "[renderer:3] Boom (log-3: http://tauri.localhost/assets/index.js:12)");
    }

    #[test]
    fn empty_source_falls_back_to_renderer() {
        let (_, line) = renderer_log_line("log", "hi", "  ", "main");
        assert_eq!(line, "[renderer:1] hi (main: renderer)");
    }

    #[test]
    fn long_messages_are_cut_on_a_char_boundary() {
        let long = "ş".repeat(MAX_RENDERER_MESSAGE_CHARS + 10);
        let (_, line) = renderer_log_line("log", &long, "s", "main");
        let expected = format!("[renderer:1] {}… [truncated] (main: s)", "ş".repeat(MAX_RENDERER_MESSAGE_CHARS));
        assert_eq!(line, expected);

        let exact = "a".repeat(MAX_RENDERER_MESSAGE_CHARS);
        let (_, line) = renderer_log_line("log", &exact, "s", "main");
        assert!(!line.contains("truncated"));
    }
}
