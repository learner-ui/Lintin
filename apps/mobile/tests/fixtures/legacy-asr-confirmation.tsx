// Historical ASR-only confirmation fixture; not part of the product bundle.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { EpisodeProcessConfirmSurface } from '../../../../web/app/dashboard/episodes/[id]/episode-process-confirm-surface';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import type { ASRStart } from '../../src/asr/asr-client';

type Props = {
  request: ASRStart; description: string; replacing: boolean;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  onStart: (request: ASRStart) => Promise<unknown>; onClose: () => void;
};

/** Only the explicit Continue action submits; the captured request ID survives a failed reply. */
export function DeviceASRStartConfirmation({ request, description, replacing, returnFocusRef, onStart, onClose }: Props) {
  const { text } = useLanguage();
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => { pending.current?.abort(); }, []);
  const cancel = useCallback(() => { if (!pending.current) onClose(); }, [onClose]);
  async function submit() {
    if (pending.current) return;
    const controller = new AbortController(); pending.current = controller;
    setBusy(true); setError('');
    try {
      // Aborting this UI lifecycle never cancels an explicitly authorized Native task.
      await onStart(request);
      if (!controller.signal.aborted) onClose();
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : text('任务创建失败，请重试。', 'Could not create the task. Try again.'));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      if (pending.current === controller) pending.current = null;
    }
  }
  return createPortal(<EpisodeProcessConfirmSurface open title={replacing ? text('重新识别', 'Transcribe again') : text('生成逐字稿', 'Generate transcript')}
    description={description} ready loading={false} busy={busy} error={error} text={text}
    onConfirm={() => void submit()} onCancel={cancel} returnFocusRef={returnFocusRef} />, document.body);
}
