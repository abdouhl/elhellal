-- Whatever readers publish waits for review: `draft` is what they sent, `live`
-- what everyone sees (NULL until something is approved). An edit to something
-- approved leaves `live` alone until the edit is approved too. `rev` grows with
-- every change, so an approval only counts for the version that was looked at.

CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    handle TEXT NOT NULL UNIQUE,
    -- the handle in `draft`, held for them until it is approved
    next_handle TEXT UNIQUE,
    -- JSON: name, bio, link, image, cover
    live TEXT,
    draft TEXT,
    -- new | pending | rejected | live
    state TEXT NOT NULL DEFAULT 'new',
    rev INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    -- JSON: saved, liked, following (private)
    lists TEXT NOT NULL DEFAULT '{}',
    blocked INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,
    changed INTEGER NOT NULL
);
CREATE INDEX accounts_state ON accounts (state, changed);

-- Any verified address opens the account. Never shown to anyone else.
CREATE TABLE emails (
    email TEXT PRIMARY KEY,
    account TEXT NOT NULL
);
CREATE INDEX emails_account ON emails (account);

-- Only hashes of the secrets are stored: sessions, codes, guest cookies, private links.
CREATE TABLE sessions (
    hash TEXT PRIMARY KEY,
    account TEXT NOT NULL,
    expires INTEGER NOT NULL
);
CREATE INDEX sessions_account ON sessions (account);

CREATE TABLE codes (
    challenge TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    -- set when adding a second address to an account
    account TEXT NOT NULL DEFAULT '',
    hash TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    -- salted hash, never the IP itself
    ip TEXT NOT NULL,
    created INTEGER NOT NULL
);
CREATE INDEX codes_email ON codes (email, created);
CREATE INDEX codes_ip ON codes (ip, created);
CREATE INDEX codes_created ON codes (created);

CREATE TABLE follows (
    account TEXT NOT NULL,
    target TEXT NOT NULL,
    PRIMARY KEY (account, target)
);
CREATE INDEX follows_target ON follows (target);

CREATE TABLE posts (
    id TEXT PRIMARY KEY,
    -- NULL: published without an account
    account TEXT,
    type TEXT NOT NULL,
    live TEXT,
    draft TEXT,
    -- the writer's name is not shown
    hidden INTEGER NOT NULL DEFAULT 0,
    -- pending | rejected | live
    state TEXT NOT NULL DEFAULT 'pending',
    rev INTEGER NOT NULL DEFAULT 1,
    note TEXT NOT NULL DEFAULT '',
    -- account-less posts: hash of the private link's key, salted hash of the IP
    key TEXT,
    ip TEXT,
    created INTEGER NOT NULL,
    changed INTEGER NOT NULL,
    edited INTEGER
);
CREATE INDEX posts_state ON posts (state, changed);
CREATE INDEX posts_created ON posts (created);
CREATE INDEX posts_account ON posts (account, created);
CREATE INDEX posts_ip ON posts (ip, created);

-- Which browsers hold an account-less post (hash of their guest cookie).
CREATE TABLE post_guests (
    guest TEXT NOT NULL,
    post TEXT NOT NULL,
    PRIMARY KEY (guest, post)
);
CREATE INDEX post_guests_post ON post_guests (post);

CREATE TABLE images (
    file TEXT PRIMARY KEY,
    account TEXT NOT NULL,
    size INTEGER NOT NULL,
    -- 1 once something showing it was approved; until then only its owner sees it
    public INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL
);
CREATE INDEX images_account ON images (account, created);
