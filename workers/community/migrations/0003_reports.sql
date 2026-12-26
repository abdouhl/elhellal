-- Readers' reports about a post or a profile, answered in the admin panel.
-- One per reader and target: reporting again replaces the last one.
CREATE TABLE reports (
    kind TEXT NOT NULL,
    target TEXT NOT NULL,
    -- account id, or "ip:<salted hash>", replaced after a day
    reporter TEXT NOT NULL,
    reason TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created INTEGER NOT NULL,
    PRIMARY KEY (kind, target, reporter)
);
CREATE INDEX reports_reporter ON reports (reporter, created);
