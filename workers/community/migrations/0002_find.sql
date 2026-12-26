-- What a post's approved version is found by, set when it is approved (review.ts):
-- its words with Arabic spelling variants folded, and the category of an article
-- or the slug of the book or person it is about.
ALTER TABLE posts ADD COLUMN words TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN topic TEXT NOT NULL DEFAULT '';
CREATE INDEX posts_topic ON posts (topic, created);
