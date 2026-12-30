//! What one check does with a channel's list: which videos to look at and queue, which wait for
//! the user's answer after a pause, and when the next check is due. No I/O here.

use std::collections::HashSet;

use super::model::{Channel, Interval, Pause, PauseChoice, VideoState};
use super::source::Entry;

/// The most videos one check queues for a channel (also after a long time closed).
pub const MAX_PER_PASS: usize = 30;
/// How many entries a YouTube feed lists.
pub const RSS_SIZE: usize = 15;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PassPlan {
    /// Looked at one by one (`-J`): queued unless live / not started.
    pub to_probe: Vec<Entry>,
    /// Came out while the channel was paused: wait for Download / Skip.
    pub held_for_decision: Vec<Entry>,
    /// The feed's whole list is new: ask yt-dlp for the longer list before deciding.
    pub needs_fallback: bool,
}

/// The add window's "Old videos".
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OldVideos {
    OnlyNew,
    Last5,
    All,
}

/// A seen-file line: `youtube <id>` (yt-dlp's archive form).
pub fn seen_line(site: &str, id: &str) -> String {
    format!("{site} {id}")
}

/// `entries` newest first: by publish time where known, the source's own order otherwise.
fn newest_first(entries: &[Entry]) -> Vec<Entry> {
    let mut sorted = entries.to_vec();
    // Stable: entries without a time keep the source's order (yt-dlp lists newest first).
    sorted.sort_by_key(|e| std::cmp::Reverse(e.published.unwrap_or(i64::MIN)));
    sorted
}

/// `rss_feeds`: the ids each RSS feed listed (none when yt-dlp listed the channel). A full feed
/// none of whose entries were seen may have missed some: the check then asks yt-dlp for more.
pub fn plan_pass(ch: &Channel, entries: &[Entry], seen: &HashSet<String>, rss_feeds: &[Vec<String>], resumed: bool) -> PassPlan {
    let is_seen = |e: &Entry| seen.contains(&seen_line(&ch.site, &e.id));
    let row_state = |id: &str| ch.videos.iter().find(|r| r.id == id).map(|r| &r.state);
    let needs_fallback = rss_feeds
        .iter()
        .any(|feed| feed.len() >= RSS_SIZE && !feed.iter().any(|id| seen.contains(&seen_line(&ch.site, id))));

    let unseen: Vec<Entry> = newest_first(entries).into_iter().filter(|e| !is_seen(e)).collect();
    let (held_for_decision, mut to_probe): (Vec<Entry>, Vec<Entry>) = if resumed {
        // A stream already waiting before the pause is not "came out while paused".
        (unseen.into_iter().filter(|e| row_state(&e.id) != Some(&VideoState::LiveWaiting)).collect(), Vec::new())
    } else {
        (Vec::new(), unseen.into_iter().filter(|e| row_state(&e.id) != Some(&VideoState::PendingDecision)).collect())
    };
    // A stream still waiting to end may have dropped off the list: look at it again from its row.
    for r in ch.videos.iter().filter(|r| r.state == VideoState::LiveWaiting) {
        if !to_probe.iter().any(|e| e.id == r.id) {
            to_probe.push(Entry { id: r.id.clone(), url: r.url.clone(), title: r.title.clone(), published: r.published, thumb: r.thumb.clone() });
        }
    }
    to_probe.truncate(MAX_PER_PASS);
    PassPlan { to_probe, held_for_decision, needs_fallback }
}

/// One entry per video, in first-seen order; a copy without a publish time (yt-dlp's flat list)
/// takes it, the title and the picture from a later copy (a feed), so newest-first sorting holds.
pub fn merge_entries(entries: Vec<Entry>) -> Vec<Entry> {
    let mut out: Vec<Entry> = Vec::with_capacity(entries.len());
    let mut at = std::collections::HashMap::new();
    for e in entries {
        match at.get(&e.id) {
            Some(&i) => {
                let kept: &mut Entry = &mut out[i];
                kept.published = kept.published.or(e.published);
                kept.title = kept.title.take().or(e.title);
                kept.thumb = kept.thumb.take().or(e.thumb);
            }
            None => {
                at.insert(e.id.clone(), out.len());
                out.push(e);
            }
        }
    }
    out
}

/// (queue now, mark seen without queueing). Queued ones are marked seen when they are queued.
pub fn plan_add(entries: &[Entry], old: OldVideos) -> (Vec<Entry>, Vec<Entry>) {
    let mut sorted = newest_first(entries);
    match old {
        OldVideos::Last5 => {
            let rest = sorted.split_off(sorted.len().min(5));
            (sorted, rest)
        }
        OldVideos::OnlyNew | OldVideos::All => (Vec::new(), sorted),
    }
}

/// Seen lines for a feed the user just switched on (Shorts, stream recordings): its current list
/// does not download.
pub fn mark_on_enable(site: &str, entries: &[Entry]) -> Vec<String> {
    entries.iter().map(|e| seen_line(site, &e.id)).collect()
}

/// Never checked, or the interval has passed (also after the computer slept through it).
pub fn next_due(last_check: Option<i64>, interval: Interval, now: i64) -> bool {
    match last_check {
        None => true,
        Some(last) => now.saturating_sub(last) >= interval.secs() as i64,
    }
}

/// The pause menu's days.
pub fn valid_pause(choice: PauseChoice) -> bool {
    match choice {
        PauseChoice::Days(d) => matches!(d, 1 | 3 | 7 | 10),
        PauseChoice::UntilResumed => true,
    }
}

pub fn pause_until(choice: PauseChoice, now: i64) -> Option<i64> {
    match choice {
        PauseChoice::Days(d) => Some(now + i64::from(d) * 86_400),
        PauseChoice::UntilResumed => None,
    }
}

pub fn pause_expired(p: &Pause, now: i64) -> bool {
    p.until.is_some_and(|until| now >= until)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::follow::model::tests::{channel, row};

    fn entry(id: &str, published: Option<i64>) -> Entry {
        Entry { id: id.into(), url: format!("https://www.youtube.com/watch?v={id}"), title: None, published, thumb: None }
    }

    fn list(n: usize) -> Vec<Entry> {
        (0..n).map(|i| entry(&format!("v{i}"), Some(1_000_000 - i as i64))).collect()
    }

    fn seen_of(ids: &[&str]) -> HashSet<String> {
        ids.iter().map(|id| seen_line("youtube", id)).collect()
    }

    fn feed(entries: &[Entry]) -> Vec<String> {
        entries.iter().map(|e| e.id.clone()).collect()
    }

    fn ids(entries: &[Entry]) -> Vec<&str> {
        entries.iter().map(|e| e.id.as_str()).collect()
    }

    #[test]
    fn only_unseen_newest_first() {
        let ch = channel("k");
        let entries = vec![entry("old", Some(100)), entry("new", Some(300)), entry("seen", Some(200)), entry("mid", Some(250))];
        let plan = plan_pass(&ch, &entries, &seen_of(&["seen"]), &[], false);
        assert_eq!(ids(&plan.to_probe), vec!["new", "mid", "old"]);
        assert!(plan.held_for_decision.is_empty());
        assert!(!plan.needs_fallback);
    }

    #[test]
    fn cap_is_30_per_pass() {
        let plan = plan_pass(&channel("k"), &list(45), &HashSet::new(), &[], false);
        assert_eq!(plan.to_probe.len(), MAX_PER_PASS);
        assert_eq!(plan.to_probe[0].id, "v0", "the newest go first");
        assert!(!plan.needs_fallback, "yt-dlp's list never asks for itself again");
    }

    #[test]
    fn fallback_when_no_rss_entry_is_seen() {
        let entries = list(15);
        let none_seen = plan_pass(&channel("k"), &entries, &seen_of(&["other"]), &[feed(&entries)], false);
        assert!(none_seen.needs_fallback);
        let one_seen = plan_pass(&channel("k"), &entries, &seen_of(&["v14"]), &[feed(&entries)], false);
        assert!(!one_seen.needs_fallback);
        assert_eq!(one_seen.to_probe.len(), 14);
        let short_feed = plan_pass(&channel("k"), &list(3), &HashSet::new(), &[feed(&list(3))], false);
        assert!(!short_feed.needs_fallback, "a feed shorter than 15 is the whole channel");
    }

    #[test]
    fn fallback_looks_at_each_feed_on_its_own() {
        // Uploads (15, all new) then Shorts (15, one seen): the uploads still need the longer list.
        let uploads = list(15);
        let shorts: Vec<Entry> = (0..15).map(|i| entry(&format!("s{i}"), None)).collect();
        let entries: Vec<Entry> = uploads.iter().chain(&shorts).cloned().collect();
        let plan = plan_pass(&channel("k"), &entries, &seen_of(&["s3"]), &[feed(&uploads), feed(&shorts)], false);
        assert!(plan.needs_fallback);
    }

    #[test]
    fn resumed_channel_holds_unseen_for_decision() {
        let plan = plan_pass(&channel("k"), &list(4), &seen_of(&["v3"]), &[], true);
        assert!(plan.to_probe.is_empty());
        assert_eq!(ids(&plan.held_for_decision), vec!["v0", "v1", "v2"]);
    }

    #[test]
    fn rows_waiting_for_a_decision_are_not_queued_by_a_normal_pass() {
        let mut ch = channel("k");
        ch.videos.push(row("v1", VideoState::PendingDecision));
        let plan = plan_pass(&ch, &list(3), &HashSet::new(), &[], false);
        assert_eq!(ids(&plan.to_probe), vec!["v0", "v2"]);
    }

    #[test]
    fn live_waiting_rows_are_probed_again() {
        let mut ch = channel("k");
        ch.videos.push(row("gone-from-list", VideoState::LiveWaiting));
        ch.videos.push(row("v1", VideoState::LiveWaiting));
        let plan = plan_pass(&ch, &list(2), &seen_of(&["v0"]), &[], false);
        assert_eq!(ids(&plan.to_probe), vec!["v1", "gone-from-list"]);
    }

    #[test]
    fn a_stream_waiting_before_the_pause_keeps_waiting_after_it() {
        let mut ch = channel("k");
        ch.videos.push(row("v1", VideoState::LiveWaiting));
        let plan = plan_pass(&ch, &list(3), &seen_of(&["v2"]), &[], true);
        assert_eq!(ids(&plan.held_for_decision), vec!["v0"]);
        assert_eq!(ids(&plan.to_probe), vec!["v1"], "looked at again, downloads once it has ended");
    }

    #[test]
    fn plan_add_only_new_marks_all_seen() {
        let (queue, mark) = plan_add(&list(15), OldVideos::OnlyNew);
        assert!(queue.is_empty());
        assert_eq!(mark.len(), 15);
    }

    #[test]
    fn plan_add_last5_queues_5_marks_rest() {
        let mut entries = list(15);
        entries.reverse();
        let (queue, mark) = plan_add(&entries, OldVideos::Last5);
        assert_eq!(ids(&queue), vec!["v0", "v1", "v2", "v3", "v4"]);
        assert_eq!(mark.len(), 10);
        assert!(!ids(&mark).contains(&"v0"));
    }

    #[test]
    fn merging_keeps_a_publish_time_from_the_duplicate() {
        // yt-dlp's videos tab (no times) first, then the feeds with times, Shorts newest.
        let listed = vec![entry("v1", None), entry("v2", None)];
        let feeds = vec![entry("v1", Some(300)), entry("v2", Some(200)), entry("s1", Some(250)), entry("s2", Some(100))];
        let merged = merge_entries(listed.into_iter().chain(feeds).collect());
        assert_eq!(merged.len(), 4);
        let (queue, _) = plan_add(&merged, OldVideos::Last5);
        let ids: Vec<&str> = queue.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, vec!["v1", "s1", "v2", "s2"]);
    }

    #[test]
    fn plan_add_all_queues_nothing_marks_all() {
        let (queue, mark) = plan_add(&list(7), OldVideos::All);
        assert!(queue.is_empty());
        assert_eq!(mark.len(), 7);
    }

    #[test]
    fn mark_on_enable_writes_seen_lines() {
        assert_eq!(mark_on_enable("youtube", &list(2)), vec!["youtube v0", "youtube v1"]);
    }

    #[test]
    fn next_due_after_interval_and_after_sleep() {
        assert!(next_due(None, Interval::H1, 1000));
        assert!(!next_due(Some(1000), Interval::H1, 1000 + 3599));
        assert!(next_due(Some(1000), Interval::H1, 1000 + 3600));
        assert!(next_due(Some(1000), Interval::M30, 1000 + 10 * 3600), "woke from sleep long after");
        assert!(!next_due(Some(1000), Interval::D1, 1000 + 6 * 3600));
    }

    #[test]
    fn pause_days_and_until_resumed() {
        assert_eq!(pause_until(PauseChoice::Days(3), 1000), Some(1000 + 3 * 86_400));
        assert_eq!(pause_until(PauseChoice::UntilResumed, 1000), None);
        for d in [1, 3, 7, 10] {
            assert!(valid_pause(PauseChoice::Days(d)));
        }
        assert!(!valid_pause(PauseChoice::Days(2)));
        assert!(!valid_pause(PauseChoice::Days(0)));
        assert!(valid_pause(PauseChoice::UntilResumed));
        let timed = Pause { since: 0, until: Some(500) };
        assert!(!pause_expired(&timed, 499));
        assert!(pause_expired(&timed, 500));
        assert!(!pause_expired(&Pause { since: 0, until: None }, i64::MAX));
    }
}
