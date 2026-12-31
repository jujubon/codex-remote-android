import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectArt, useProjectArt } from '../src/components/ProjectArt';
import {
  clearProjectCovers, projectCoverOwner, readProjectCovers, saveProjectCover, warmProjectCovers,
} from '../src/lib/projectCovers';

const image = 'data:image/jpeg;base64,/9j/AA==';
const owner = projectCoverOwner('paired', 'copilot', 'A')!;
const other = projectCoverOwner('other', 'copilot', 'A')!;

function FirstFrame({ account }: { account?: string }) {
  const art = useProjectArt('paired', 'copilot', account);
  return <ProjectArt id="p" cover={art.get('p')} />;
}

// Delay the read cursor independently of writes to exercise disconnect during hydration.
let cursorReady: Promise<void>;
let finishRead: () => void;
beforeEach(() => {
  let ready: () => void;
  cursorReady = new Promise(resolve => { ready = resolve; });
  vi.stubGlobal('IDBKeyRange', { bound: vi.fn() });
  vi.stubGlobal('indexedDB', { open() {
    const request = {
      onsuccess: () => {},
      result: {
        close: vi.fn(),
        transaction(_store: string, mode: string) {
          const tx = {
            oncomplete: () => {},
            objectStore: () => ({
              put: vi.fn(), delete: vi.fn(), clear: vi.fn(),
              openCursor() {
                const cursor = {
                  onsuccess: () => {},
                  result: { key: [...owner, 'p'], value: image, continue: () => tx.oncomplete() },
                };
                finishRead = () => cursor.onsuccess();
                ready();
                return cursor;
              },
            }),
          };
          if (mode === 'readwrite') queueMicrotask(() => tx.oncomplete());
          return tx;
        },
      },
    };
    queueMicrotask(() => request.onsuccess());
    return request;
  } });
});

afterEach(async () => {
  await clearProjectCovers();
  vi.unstubAllGlobals();
});

describe('first-frame project thumbnails', () => {
  it('reuses a hydrated thumbnail only for its confirmed pairing, assistant and account', async () => {
    const read = readProjectCovers(owner);
    await cursorReady;
    finishRead();
    await read;
    expect(renderToStaticMarkup(<FirstFrame account="A" />)).toContain(image);
    expect(renderToStaticMarkup(<FirstFrame account="B" />)).not.toContain(image);
    expect(renderToStaticMarkup(<FirstFrame />)).not.toContain(image);
    expect(warmProjectCovers(other)).toBeUndefined();
    expect(warmProjectCovers(projectCoverOwner('paired', 'codex'))).toBeUndefined();
  });

  it('updates and removes saved previews, then clears by pairing or globally', async () => {
    await saveProjectCover(owner, 'p', image);
    await saveProjectCover(other, 'p', image);
    expect(warmProjectCovers(owner)?.get('p')).toBe(image);
    await saveProjectCover(owner, 'p', null);
    expect(warmProjectCovers(owner)?.get('p')).toBeUndefined();
    await saveProjectCover(owner, 'p', image);
    const clearing = clearProjectCovers('paired');
    expect(warmProjectCovers(owner)).toBeUndefined();
    await clearing;
    expect(warmProjectCovers(other)?.get('p')).toBe(image);
    await clearProjectCovers();
    expect(warmProjectCovers(other)).toBeUndefined();
  });

  it('does not repopulate previews from an old read after disconnect', async () => {
    const read = readProjectCovers(owner);
    await clearProjectCovers('paired');
    finishRead();
    expect((await read).size).toBe(0);
    expect(warmProjectCovers(owner)).toBeUndefined();
  });

  it('does not discard an unrelated pairing’s pending read', async () => {
    const read = readProjectCovers(owner);
    await clearProjectCovers('other');
    finishRead();
    await read;
    expect(warmProjectCovers(owner)?.get('p')).toBe(image);
  });

  it('bounds thumbnail count and owner history', async () => {
    for (let i = 0; i < 40; i++) await saveProjectCover(owner, String(i), image);
    expect(warmProjectCovers(owner)?.size).toBe(32);
    expect(warmProjectCovers(owner)?.get('39')).toBe(image);
    for (let i = 0; i < 4; i++) await saveProjectCover(projectCoverOwner(String(i), 'codex')!, 'p', image);
    expect(warmProjectCovers(owner)).toBeUndefined();
  });
});
