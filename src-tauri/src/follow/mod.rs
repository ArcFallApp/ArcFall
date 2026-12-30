//! Channel follow: the followed channels, what each has already seen, and the
//! background check that downloads a channel's new videos with its own profile and folder.

pub mod decide;
pub mod model;
pub mod persist;
pub mod rss;
pub mod runtime;
pub mod service;
pub mod source;
