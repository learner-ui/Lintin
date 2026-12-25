import Foundation

extension LibraryDatabase {
    /// Native player calls this on its serial repository queue. Older callbacks cannot rewind newer state.
    public func savePlayback(episodeID: Int, position: Double, updatedAt: Double, duration: Double? = nil) throws {
        guard episodeID > 0, position.isFinite, position >= 0, updatedAt.isFinite, updatedAt >= 0 else {
            throw LibraryDatabaseError.invalidInput
        }
        if let duration, !duration.isFinite || duration <= 0 { throw LibraryDatabaseError.invalidInput }
        try transaction {
            try execute("""
                INSERT INTO playback(episode_id,position,updated_at) VALUES(?,?,?)
                ON CONFLICT(episode_id) DO UPDATE SET position=excluded.position,updated_at=excluded.updated_at
                WHERE excluded.updated_at >= playback.updated_at
                """, [String(episodeID),String(position),String(updatedAt)])
            // Fill missing source metadata from an actual decoded item. Never replace
            // an existing duration or store an expiring media URL as episode identity.
            if let duration {
                try execute("UPDATE episodes SET duration=? WHERE id=? AND (duration IS NULL OR duration<=0) AND NOT EXISTS(SELECT 1 FROM ai_bundle_attempts WHERE episode_id=episodes.id AND status='PENDING')",
                            [String(duration), String(episodeID)])
            }
        }
    }
}
