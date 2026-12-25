import { library } from '../library/native-library-plugin';

/** A mounted player's immutable account identity travels with every command, including late callbacks. */
export function scopedPlaybackLibrary(libraryScope: string) {
  const scope = { libraryScope };
  return {
    capabilities: library.capabilities,
    addListener: library.addListener,
    playerState: () => library.playerState(scope),
    playEpisode: (options: Parameters<typeof library.playEpisode>[0]) => library.playEpisode({ ...options, ...scope }),
    playerCommand: (options: Parameters<typeof library.playerCommand>[0]) => library.playerCommand({ ...options, ...scope }),
    clipReview: (options: Parameters<typeof library.clipReview>[0]) => library.clipReview({ ...options, ...scope }),
    externalMedia: (options: Parameters<typeof library.externalMedia>[0]) => library.externalMedia({ ...options, ...scope }),
    queueState: () => library.queueState(scope),
    queueMetadata: () => library.queueMetadata(scope),
    queueCommand: (options: Parameters<typeof library.queueCommand>[0]) => library.queueCommand({ ...options, ...scope }),
    reorderQueue: (options: Parameters<typeof library.reorderQueue>[0]) => library.reorderQueue({ ...options, ...scope }),
    clearQueue: (options: Parameters<typeof library.clearQueue>[0]) => library.clearQueue({ ...options, ...scope }),
    saveQueueAsList: (options: Parameters<typeof library.saveQueueAsList>[0]) => library.saveQueueAsList({ ...options, ...scope }),
  };
}
