-- The notice of large files was made at 100 MB; it now says 1 GB, and is made again when files reach that.
DELETE FROM "file_notices" WHERE "kind" = 'storage';
