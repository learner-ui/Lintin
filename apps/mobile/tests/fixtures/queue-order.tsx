import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { useNativeQueue } from '../../src/player/use-native-queue';

function QueueProbe() {
  const queue = useNativeQueue();
  const [result, setResult] = useState('');
  return <>
    <output data-testid="state">{JSON.stringify(queue.state)}</output>
    <output data-testid="error">{queue.error}</output>
    <output data-testid="result">{result}</output>
    <button disabled={!queue.ready || queue.busy} onClick={() => {
      setResult('pending');
      void queue.reorder([3, 2]).then(() => setResult('saved'), () => setResult('rejected'));
    }}>Reorder</button>
    <button disabled={!queue.ready || queue.busy} onClick={() => {
      setResult('pending');
      void queue.save('夜间列表').then(list => setResult(`savedList:${list.id}`), () => setResult('rejected'));
    }}>Save list</button>
    <button disabled={!queue.ready || queue.busy} onClick={() => {
      setResult('pending');
      void queue.clear().then(() => setResult('cleared'), () => setResult('rejected'));
    }}>Clear</button>
    <button disabled={!queue.ready || queue.busy} onClick={() => {
      setResult('pending');
      void queue.remove(1).then(() => setResult('removed'), () => setResult('rejected'));
    }}>Remove current</button>
  </>;
}
createRoot(document.getElementById('root')!).render(<QueueProbe />);
