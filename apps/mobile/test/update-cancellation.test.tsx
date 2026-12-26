import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DownloadProgress } from '../src/components/ComputerUtilities';
import { applyPhoneProgress, cancellableAttempt, hostUpdateRunning, type HostUpdate, type PhoneUpdateProgress } from '../src/lib/updates';

const phone: PhoneUpdateProgress = { version: '1.35.0', attemptId: 'second', stage: 'downloading' };

it('uses a matching attempt for preparing, transferring and verifying on the phone', () => {
  for (const stage of ['preparing', 'downloading', 'verifying'] as const)
    expect(cancellableAttempt({ ...phone, stage })).toBe('second');
  expect(applyPhoneProgress(phone, { stage: 'idle', attemptId: 'first' })).toBe(phone);
  expect(applyPhoneProgress(phone, { stage: 'idle', attemptId: 'second' })).toBeUndefined();
  expect(applyPhoneProgress(phone, { stage: 'idle' })).toBeUndefined();
});

it('keeps old hosts read-only and hides cancellation at handoff even if a stale id remains', () => {
  const host: HostUpdate = { version: '1.35.0', stage: 'pending' };
  expect(cancellableAttempt(host)).toBeUndefined();
  expect(hostUpdateRunning(host)).toBe(true);
  expect(cancellableAttempt({ ...host, attemptId: 'active' })).toBe('active');
  expect(cancellableAttempt({ ...host, attemptId: 'active', stage: 'downloading' })).toBe('active');
  for (const stage of ['switching', 'completed', 'cancelled', 'failed'] as const) {
    const next = { ...host, stage, attemptId: 'x' };
    expect(cancellableAttempt(next)).toBeUndefined();
    expect(hostUpdateRunning(next)).toBe(stage === 'switching');
  }
});

it('names each stop control for its device and keeps progress accessible with or without a size', () => {
  const view = renderToStaticMarkup(<>
    <DownloadProgress label="手机 APK" detail="下载中" bytes={{ downloadedBytes: 10, totalBytes: 25 }} onCancel={async () => {}} />
    <DownloadProgress label="电脑 ZIP" detail="准备下载" onCancel={async () => {}} />
  </>);
  expect(view).toContain('aria-label="取消手机 APK 下载"');
  expect(view).toContain('aria-label="取消电脑 ZIP 下载"');
  expect(view).toContain('aria-valuenow="40"');
  expect(view).toContain('data-indeterminate="true"');
  expect(renderToStaticMarkup(<DownloadProgress label="电脑 ZIP" detail="正在校验" />)).not.toContain('<button');
});
