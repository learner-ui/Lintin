import { useLocation, useNavigate } from 'react-router';
import '../../../../web/app/dashboard/settings/developer-settings.css';
import { AppIcon } from '../../../../web/components/AppIcon';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { ShellLink } from '../../../../web/components/ShellPlatform';
import { ASRProviderSettingsSurface } from '../../../../web/app/dashboard/settings/asr-provider-settings-surface';
import { LLMProviderSettingsSurface } from '../../../../web/app/dashboard/settings/llm-provider-settings-surface';
import poolStyles from './asr-pool-monitor.module.css';
import { DeviceASRPoolMonitor } from './DeviceASRPoolMonitor';
import { cloudASRProviderPorts, cloudLLMProviderPorts } from './device-provider-ports';

type DeveloperTab = 'llm' | 'asr' | 'pool';

export function DeviceDeveloperSettings() {
  const navigate = useNavigate();
  const { search } = useLocation();
  const { text } = useLanguage();
  const provider = new URLSearchParams(search).get('provider');
  const tab: DeveloperTab = provider === 'pool' ? 'pool' : provider === 'asr' ? 'asr' : 'llm';

  const selectTab = (next: DeveloperTab) => {
    if (next !== tab) {
      navigate(`/dashboard/settings?section=developer&provider=${next}`, { replace: true });
    }
  };

  return (
    <div className="developer-settings">
      <div
        className={`developer-provider-tabs ${poolStyles.withPool}`}
        role="tablist"
        aria-label={text('开发者服务类型', 'Developer provider type')}
      >
        <button
          id="developer-tab-llm"
          type="button"
          role="tab"
          aria-label={text('大语言模型 API', 'LLM Providers')}
          aria-selected={tab === 'llm'}
          aria-controls="developer-panel-llm"
          className={tab === 'llm' ? 'active' : ''}
          onClick={() => selectTab('llm')}
        >
          {text('语言模型', 'LLM APIs')}
        </button>
        <button
          id="developer-tab-asr"
          type="button"
          role="tab"
          aria-label={text('ASR 转录 API', 'ASR Providers')}
          aria-selected={tab === 'asr'}
          aria-controls="developer-panel-asr"
          className={tab === 'asr' ? 'active' : ''}
          onClick={() => selectTab('asr')}
        >
          {text('语音转录', 'ASR APIs')}
        </button>
        <button
          id="developer-tab-pool"
          type="button"
          role="tab"
          aria-label={text('ASR 服务看板', 'ASR Monitor')}
          aria-selected={tab === 'pool'}
          aria-controls="developer-panel-pool"
          className={tab === 'pool' ? 'active' : ''}
          onClick={() => selectTab('pool')}
        >
          {text('ASR 看板', 'ASR Monitor')}
        </button>
      </div>

      {tab === 'llm' ? (
        <div id="developer-panel-llm" role="tabpanel" aria-labelledby="developer-tab-llm">
          <LLMProviderSettingsSurface ports={cloudLLMProviderPorts} />
        </div>
      ) : null}
      {tab === 'asr' ? (
        <div id="developer-panel-asr" role="tabpanel" aria-labelledby="developer-tab-asr">
          <ASRProviderSettingsSurface ports={cloudASRProviderPorts} />
        </div>
      ) : null}
      {tab === 'pool' ? (
        <div id="developer-panel-pool" role="tabpanel" aria-labelledby="developer-tab-pool">
          <DeviceASRPoolMonitor />
        </div>
      ) : null}

      <section className="settings-panel">
        <div className="settings-panel-heading">
          <h2>{text('服务器运维页面', 'Server Administration Pages')}</h2>
          <p>{text('访问公共语料源配置与后台处理任务队列。', 'Manage public RSS corpus feeds and inspect background processing jobs.')}</p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginTop: '12px' }}>
          <ShellLink className="settings-secondary-button" href="/dashboard/public-corpus">
            <AppIcon name="rss" size={16} />
            {text('公共语料来源', 'Public Feed Sources')}
          </ShellLink>
          <ShellLink className="settings-secondary-button" href="/dashboard/jobs">
            <AppIcon name="clock" size={16} />
            {text('处理任务', 'Processing Jobs')}
          </ShellLink>
        </div>
      </section>
    </div>
  );
}
