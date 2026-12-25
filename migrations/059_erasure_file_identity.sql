-- A delayed cleanup must not unlink a new file that reused an old episode path.
ALTER TABLE account_erasure_files ADD COLUMN file_identity TEXT NOT NULL DEFAULT '';
