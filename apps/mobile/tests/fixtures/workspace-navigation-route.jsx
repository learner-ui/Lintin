import {useMemo,useSyncExternalStore} from 'react';
import {hashRouteURL} from '../../src/navigation/hash-route-url';
export const native=new URLSearchParams(location.search).get('fixture')==='native';
const subscribe=fn=>{addEventListener('popstate',fn);return ()=>removeEventListener('popstate',fn);};
export const readURL=()=>native?hashRouteURL(new URL(location.href)):new URL(location.href);
export const router={replace:(href,options)=>{window.navWrites.push({href,options});history.replaceState({},'',native?'#'+href:href);dispatchEvent(new PopStateEvent('popstate'));}};
export function useRouter(){return router;}
export function useSearchParams(){const value=useSyncExternalStore(subscribe,()=>readURL().search);return useMemo(()=>new URLSearchParams(value),[value]);}
