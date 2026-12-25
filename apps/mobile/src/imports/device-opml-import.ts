import { OpmlImportFailure, type OpmlImportPort } from '../../../../web/app/dashboard/import/use-opml-import-batch';
import { importDeviceFeed, previewDeviceFeed } from '../library/native-library';
import { nativeSavedLists } from '../lists/native-saved-lists';

/** The Web OPML batch on the device. Each feed is one native import whose request ID is the resumable job: a replay
 * with the same ID returns the saved result. A native rejection is final for that row (the import is atomic). */
export const deviceOpmlImport: OpmlImportPort = {
  preview: previewDeviceFeed,
  async run(feed, queued, signal) {
    const requestID = feed.jobId ?? crypto.randomUUID();
    queued(requestID);
    try {
      const result = await importDeviceFeed({ requestID, url: feed.url, limit: 20, visibility: feed.visibility }, signal);
      return { podcastId: result.podcastID };
    } catch (reason) {
      if (signal.aborted) throw reason;
      throw new OpmlImportFailure(reason instanceof Error ? reason.message : '导入失败');
    }
  },
  enableNotifications: async (podcastId, signal) => { await nativeSavedLists.podcastState(podcastId, { notifications_enabled: true }, signal); },
};
