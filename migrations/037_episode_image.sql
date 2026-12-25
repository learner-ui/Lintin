-- RSS item artwork is independent from the owning podcast's channel artwork.
ALTER TABLE episodes ADD COLUMN image_url TEXT;
