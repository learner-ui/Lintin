import { useEffect, useRef, useState } from 'react';
import { AudioUploadForm, type UploadFeedback } from '../../../../web/app/dashboard/upload/audio-upload-form';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { cloudPlugin, cloudUploadAudio, requireCloudDevice } from '../cloud/cloud-client';
import { notifyLibraryChanged } from '../library/native-library';
import { createUploadSession, emptyUpload, type UploadBridge, type UploadState } from './audio-upload-session';
import { useUploadKeyboardViewport } from './upload-keyboard-viewport';

const bridge: UploadBridge = {
  prepareAudio: () => cloudPlugin.pickUploadAudio({ confirmed: true }),
  commitAudio: async ({ token, title, description, keywords, speakers }) => {
    const result = await cloudUploadAudio({ token, title, description, keywords, speakers });
    const episodeID = Number(result.episode_id ?? result.episode?.id ?? 0);
    if (!Number.isSafeInteger(episodeID) || episodeID <= 0) {
      throw new Error('云端上传未返回有效的单集标识。');
    }
    notifyLibraryChanged();
    return { cancelled: false, episodeID };
  },
  discardAudio: async ({ token }) => {
    await cloudPlugin.discardUploadAudio({ token });
  },
};

export function DeviceAudioUpload() {
  useUploadKeyboardViewport();
  const { text } = useLanguage();
  const [state, setState] = useState<UploadState>(emptyUpload);
  const [dragging, setDragging] = useState(false);
  const session = useRef<ReturnType<typeof createUploadSession> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const current = createUploadSession(bridge, requireCloudDevice, setState, () => console.warn('Audio import draft cleanup deferred to native restart.'));
    session.current = current;
    return () => { session.current = null; void current.dispose(); };
  }, []);
  const { title, description, keywords, speakers, draft, error, phase } = state;
  const busy = ['choosing', 'saving', 'removing'].includes(phase);
  const libraryHref = '/dashboard/episodes?view=uploads';
  const feedback: UploadFeedback | null = phase === 'complete' ? {
    status: 'succeeded', label: text('音频已加入资料库', 'Audio added to the library'), detail: draft?.name || '', progress: 100,
    href: libraryHref, linkLabel: text('打开资料库', 'Open library'),
  } : phase === 'saving' ? {
    status: 'uploading', label: text('正在读取音频信息', 'Reading audio metadata'), detail: draft?.name || '',
  } : null;
  const unsupportedDrop = () => session.current?.report(text('请点击选择文件，使用系统文件选择器导入音频。', 'Choose audio using the system file picker.'));
  return <AudioUploadForm {...{ inputRef, title, description, keywords, speakers, dragging, busy, feedback, libraryHref }}
    file={draft ? { name: draft.name, size: draft.bytes, type: '' } : null} message={error} lockFields={busy} lockMetadata={state.submitted} saveDisabled={phase === 'complete'}
    busyLabel={phase === 'choosing' ? text('正在选择文件…', 'Choosing file…') : undefined}
    deviceStorageNote={text('• 上传的音频只保存在你的云端私有工作区，仅本人可见，不会进入公共目录；AI 处理需主动触发并确认。', '• Uploaded audio stays private in your cloud workspace and never enters the public catalog.')}
    setTitle={value => session.current?.change('title', value)} setDescription={value => session.current?.change('description', value)}
    setKeywords={value => session.current?.change('keywords', value)} setSpeakers={value => session.current?.change('speakers', value)}
    setDragging={setDragging} chooseFile={unsupportedDrop} chooseNative={() => { void session.current?.choose(); }}
    removeFile={() => { void session.current?.remove(); }} drop={event => { event.preventDefault(); setDragging(false); unsupportedDrop(); }}
    submit={event => { event.preventDefault(); void session.current?.save(); }} />;
}
