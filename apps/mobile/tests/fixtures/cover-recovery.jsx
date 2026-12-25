import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ContentCoverImage } from '../../../../web/components/ContentCoverImage';

function Fixture() {
  const [src, setSrc] = useState('/cover-primary.svg');
  return <><style>{'[data-cover] img, [data-bbc] img { width: 80px; height: 80px; object-fit: cover; }'}</style><button onClick={() => setSrc('/cover-new.svg')}>Change</button><div data-cover style={{ width: 80, height: 80 }}>
    <ContentCoverImage src={src} fallbackSrc="/cover-backup.svg" fallback={<span data-placeholder>Cover</span>} />
  </div>{['p0hxqkd0', 'p0pc2j9y', 'p0pf58b5'].map(id => <div key={id} data-bbc={id} style={{ width: 80, height: 80 }}>
    <ContentCoverImage src={`http://ichef.bbci.co.uk/images/ic/3000x3000/${id}.jpg`} fallback={<span>Missing BBC</span>} />
  </div>)}</>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
