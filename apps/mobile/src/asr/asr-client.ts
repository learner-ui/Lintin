import { readASRState, readTranscriptPage, type TranscriptSummary } from './asr-contract.ts';

export type ASRStart = {
  episodeID: number; providerID: string; providerRevision: number; requestID: string; confirmed: true;
};
export type ASRBridge = {
  episodeState(options: { episodeID: number }): Promise<unknown>;
  start(options: ASRStart): Promise<unknown>;
  cancel(options: { taskID: string; confirmed: true }): Promise<unknown>;
  resumeRemote(options: { taskID: string }): Promise<unknown>;
  segments(options: { episodeID: number; taskID: string; offset: number; limit: number; projectionID?: string }): Promise<unknown>;
  deleteTranscript(options: { episodeID: number; expectedRevision: number; confirmed: true }): Promise<unknown>;
};

// Abort discards a page's late result. It never pretends to cancel a native or provider task.
export function createASRClient(bridge: ASRBridge, requireDevice: () => void) {
  async function read<T>(signal: AbortSignal, request: () => Promise<unknown>, decode: (value: unknown) => T) {
    requireDevice(); signal.throwIfAborted();
    const value = await request();
    signal.throwIfAborted();
    return decode(value);
  }
  return {
    state: (episodeID: number, signal: AbortSignal) =>
      read(signal, () => bridge.episodeState({ episodeID }), value => readASRState(value, episodeID)),
    page: (transcript: TranscriptSummary, offset: number, signal: AbortSignal, limit = 100) =>
      read(signal, () => bridge.segments({ episodeID: transcript.episodeID, taskID: transcript.taskID, offset, limit,
        ...(transcript.projectionID ? { projectionID: transcript.projectionID } : {}) }),
        value => readTranscriptPage(value, transcript, offset, limit)),
    async start(request: ASRStart) {
      requireDevice();
      if (request.confirmed !== true) throw new Error('请确认本次转录。');
      // The caller retains the UUID until this attempt is resolved; the client must not mint a new one on retry.
      return readASRState(await bridge.start(request), request.episodeID);
    },
    async cancel(taskID: string, confirmed: true) {
      requireDevice();
      if (confirmed !== true) throw new Error('请确认停止任务。');
      await bridge.cancel({ taskID, confirmed });
    },
    async resumeRemote(taskID: string) {
      requireDevice();
      await bridge.resumeRemote({ taskID });
    },
    async remove(episodeID: number, expectedRevision: number, confirmed: true) {
      requireDevice();
      if (confirmed !== true) throw new Error('请确认删除逐字稿。');
      return readASRState(await bridge.deleteTranscript({ episodeID, expectedRevision, confirmed }), episodeID);
    },
  };
}
export type ASRClient = ReturnType<typeof createASRClient>;
