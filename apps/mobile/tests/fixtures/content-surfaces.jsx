import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {SettingsInfoDialog as Before} from './generated-content-dialog-before';
import {SettingsInfoDialog as After} from '../../../../web/app/dashboard/settings/settings-info-dialog';
import {SettingsControlRow} from '../../../../web/app/dashboard/settings/settings-control-row';
import {LanguageProvider} from '../../../../web/components/LanguageProvider';
import '../../src/navigation/web-shell-styles';
import '../../../../web/app/settings-provider.css';
import '../../../../web/app/dashboard/settings/settings-controls.css';
const before=new URLSearchParams(location.search).get('mode')==='before',Dialog=before?Before:After;
function Fixture(){const[open,setOpen]=useState(false);return <><button id="trigger" onClick={()=>setOpen(true)}>打开</button><main className="settings-section-content"><section className="settings-reference-group">{before?<div className="settings-reference-row settings-control-row"><div><strong>主题</strong></div><button>相同操作</button></div>:<SettingsControlRow label="主题"><button>相同操作</button></SettingsControlRow>}</section></main>{open&&<Dialog title="原设置弹窗" description="同一段内容，同一组样式与动画。" onClose={()=>setOpen(false)}/>}</>}
createRoot(document.getElementById('root')).render(<LanguageProvider><Fixture/></LanguageProvider>);
