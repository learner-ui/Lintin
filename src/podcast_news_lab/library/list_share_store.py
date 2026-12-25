"""List-sharing store compatibility owner."""

from podcast_news_lab.db import Database
from podcast_news_lab.library.share_store import LibraryShareStore


class ListShareStore(LibraryShareStore):
    def __init__(self, database: Database) -> None:
        super().__init__(database, "list")
