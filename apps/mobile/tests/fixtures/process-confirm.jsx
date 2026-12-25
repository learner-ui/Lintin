import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { EpisodeProcessConfirmDialog } from './generated-process-confirm';
import { EpisodeProcessConfirmDialog as Before } from './process-confirm-before';
import { DeviceASRStartConfirmation } from './legacy-asr-confirmation';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import '../../src/navigation/web-shell-styles';
import '../../../../web/app/episode-unprocessed.css';

const text = (zh, _en) => zh;
function Fixture() {
  const [open, setOpen] = useState(true);
  const trigger = useRef(null);
  const params = new URLSearchParams(location.search);
  const state = params.get('state');
  const Dialog = params.get('mode') === 'before' ? Before : EpisodeProcessConfirmDialog;
  if (params.get('mode') === 'native') return <LanguageProvider><button id="trigger" ref={trigger} onClick={() => setOpen(true)}>打开处理确认</button>
    {open && <DeviceASRStartConfirmation replacing={false} returnFocusRef={trigger} onClose={() => setOpen(false)}
      request={{ episodeID: 1, providerID: '00000000-0000-4000-8000-000000000002', providerRevision: 1, requestID: '00000000-0000-4000-8000-000000000001', confirmed: true }}
      description="音频将发送至 测试转录服务 进行转录，逐字稿将由 测试文本服务 生成摘要等内容。处理可能产生第三方费用。"
      onStart={() => state === 'busy' ? new Promise(() => {}) : Promise.reject(new Error('任务创建失败，请重试。'))} />}</LanguageProvider>;
  return <><button id="trigger" onClick={() => setOpen(true)}>打开处理确认</button><Dialog
    open={open} episodeTitle="测试单集" asrProfile={state === 'missing' ? null : { display_name: '测试转录服务', provider_type: 'elevenlabs' }}
    aiProvider={state === 'missing' ? null : { provider_name: '测试文本服务' }} loading={state === 'loading'} busy={state === 'busy'}
    error={state === 'error' ? '任务创建失败，请重试。' : ''} includeAI text={text} onConfirm={() => {}} onCancel={() => setOpen(false)} /></>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
