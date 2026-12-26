import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectArt, projectDesign } from '../src/components/ProjectArt';
import { AssistantIllustration } from '../src/components/AssistantIllustration';
import {
  clearProjectCovers, isCoverImage, prepareProjectCover, projectCoverId, projectCoverOwner, saveProjectCover,
} from '../src/lib/projectCovers';

describe('project artwork', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('separates pairing and assistant, requiring a verified account scope for Copilot', () => {
    expect(projectCoverOwner('', 'codex')).toBeUndefined();
    expect(projectCoverOwner('host', 'copilot', '')).toBeUndefined();
    const owners = [
      projectCoverOwner('host', 'codex'), projectCoverOwner('host2', 'codex'), projectCoverOwner('host', 'antigravity'),
      projectCoverOwner('host', 'copilot', 'A'), projectCoverOwner('host', 'copilot', 'B'),
    ];
    expect(new Set(owners.map(owner => JSON.stringify(owner))).size).toBe(owners.length);
  });

  it('uses desktop group IDs and normalizes Windows paths, keeping distinct project names', () => {
    expect(projectCoverId('codex', 'desktop:Ab')).toBe('desktop:Ab');
    expect(projectCoverId('codex', 'D:/a/B/')).toBe(projectCoverId('codex', 'd:\\A\\b'));
    expect(projectCoverId('antigravity', '/a/B')).not.toBe(projectCoverId('antigravity', '/a/b'));
    expect(projectCoverId('copilot', 'C:Alpha')).not.toBe(projectCoverId('copilot', 'C:alpha'));
  });

  it('only accepts bounded, embedded JPEG thumbnails and never requests external image URLs', async () => {
    const owner = projectCoverOwner('host', 'codex')!;
    for (const value of ['https://invalid.example/photo', 'data:image/svg+xml;base64,abc', 'data:image/jpeg;base64,/9j/' + 'a'.repeat(65536)]) {
      expect(isCoverImage(value)).toBe(false);
      await expect(saveProjectCover(owner, 'id', value)).rejects.toThrow('无效');
    }
    await expect(prepareProjectCover({ type: 'image/svg+xml', size: 100 } as File)).rejects.toThrow('JPG');
    await expect(prepareProjectCover({ type: 'image/jpeg', size: 20 * 1024 * 1024 } as File)).rejects.toThrow('16 MB');
    await expect(clearProjectCovers('')).resolves.toBeUndefined();
  });

  it('center crops and re-encodes a thumbnail without saving the original file, and releases the bitmap', async () => {
    const bitmap = { width: 300, height: 200, close: vi.fn() };
    const ctx = { drawImage: vi.fn(), fillRect: vi.fn() };
    const canvas = { getContext: () => ctx, toDataURL: vi.fn(() => 'data:image/jpeg;base64,/9j/AA==') };
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
    vi.stubGlobal('document', { createElement: () => canvas });
    const input = { type: 'image/png', size: 4000 } as File;
    expect(await prepareProjectCover(input)).toBe('data:image/jpeg;base64,/9j/AA==');
    expect(ctx.drawImage).toHaveBeenCalledWith(bitmap, 50, 0, 200, 200, 0, 0, 144, 144);
    expect(canvas.toDataURL).toHaveBeenCalledWith('image/jpeg', expect.any(Number));
    canvas.toDataURL.mockReturnValue('data:,');
    await expect(prepareProjectCover(input)).rejects.toThrow('压缩失败');
    expect(bitmap.close).toHaveBeenCalledTimes(2);
  });

  it('keeps the pin visible on custom artwork and decorative illustrations out of accessible names', () => {
    const designs = Array.from({ length: 64 }, (_, i) => projectDesign('project' + i));
    expect(new Set(designs.map(item => item.tone)).size).toBeGreaterThan(3);
    expect(new Set(designs.map(item => item.path)).size).toBeGreaterThan(3);
    const pinned = renderToStaticMarkup(<ProjectArt id="abc" cover="data:image/jpeg;base64,/9j/AA==" pin={<span />} />);
    expect(pinned).toContain('project-art-pin');
    expect(pinned).toContain('<img');
    for (const assistant of ['codex', 'copilot', 'antigravity'] as const) {
      const empty = renderToStaticMarkup(<AssistantIllustration assistant={assistant} />);
      expect(empty).toContain('aria-hidden="true"');
      expect(empty).not.toContain('href');
      expect(renderToStaticMarkup(<AssistantIllustration assistant={assistant} search />)).not.toBe(empty);
    }
  });
});
