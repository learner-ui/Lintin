import Foundation

extension LibraryDatabase {
    /// Names belong to a resource kind. Preserve identities and all foreign-key children
    /// while removing the old global UNIQUE constraint inside the owner's transaction.
    func migrateSavedListNames() throws {
        let children = ["episode_list_memberships", "podcast_list_memberships", "clip_list_memberships", "list_metadata"]
        for table in children {
            try execute("CREATE TEMP TABLE saved_\(table) AS SELECT * FROM \(table)")
            try execute("DELETE FROM \(table)")
        }
        try execute("CREATE TABLE episode_lists_scoped(id INTEGER PRIMARY KEY, name TEXT NOT NULL CHECK(length(name)>0))")
        try execute("INSERT INTO episode_lists_scoped SELECT id,name FROM episode_lists")
        try execute("DROP TABLE episode_lists")
        try execute("ALTER TABLE episode_lists_scoped RENAME TO episode_lists")
        try execute("CREATE INDEX episode_lists_name ON episode_lists(name)")
        for table in children {
            try execute("INSERT INTO \(table) SELECT * FROM saved_\(table)")
            try execute("DROP TABLE saved_\(table)")
        }
        try execute("PRAGMA user_version=39")
    }
}
