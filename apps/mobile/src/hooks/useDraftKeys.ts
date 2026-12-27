import { useEffect, useState } from 'react';
import { attachmentDraftKeys } from '../lib/attachmentDrafts';
import { draftIndexUpdates, textDraftKeys } from '../lib/composerDraft';

export function useDraftKeys(prefix: string) {
  const [index, setIndex] = useState<{ prefix: string; keys: Set<string> }>();
  useEffect(() => {
    if (!prefix) return;
    let revision = 0;
    const update = () => {
      const current = ++revision;
      const keys = textDraftKeys(prefix);
      setIndex({ prefix, keys });
      void attachmentDraftKeys(prefix).then(files => {
        if (current === revision && files.size) setIndex({ prefix, keys: new Set([...keys, ...files]) });
      });
    };
    update();
    draftIndexUpdates.addEventListener('change', update);
    return () => { revision++; draftIndexUpdates.removeEventListener('change', update); };
  }, [prefix]);
  return index?.prefix === prefix ? index.keys : undefined;
}
