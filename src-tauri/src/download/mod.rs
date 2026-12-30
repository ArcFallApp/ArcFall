// Download: the manager actor, yt-dlp arguments, process supervision and output parsing.

pub mod args_builder;
pub mod output_template;
pub mod custom_template;
pub mod file_name_fields;
pub mod manager;
pub mod metadata_service;
pub mod output_resolver;
pub mod process_supervisor;
pub mod progress_parser;
pub mod state;
pub mod tv_check;
pub mod partial_cleanup;
pub mod secret_mask;
pub mod cookie_copy;
