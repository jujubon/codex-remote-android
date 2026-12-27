import { useMemo, useCallback, type RefObject } from 'react';
import type { RemoteConfig } from '../lib/configStore';
import type { MessageAttachment } from '../types/protocol';
import { AttachmentUploads } from '../lib/attachmentUpload';
import { registerInboxUpload } from '../lib/deviceTools';
import { uploadRemoteFile } from '../lib/fileTransfer';
import { checkUpload, untilCancelled, type UploadReporter } from '../lib/activeUploads';

export function useConversationUploads(config: RemoteConfig | null, deleteAttachmentsAfterTurn: boolean,
  attachmentCleanupRef: RefObject<boolean>, socketRef: RefObject<{ serverUrl?: string } | null | undefined>,
  serverIdRef: RefObject<string | undefined>, syncVersionRef: RefObject<string | undefined>) {
  const attachmentUploads = useMemo(() => new AttachmentUploads(), [config]);
  return useCallback(async (files: File[], inboxId?: string[], threadId?: string, onProgress?: UploadReporter) => {
    if (files.length === 0 && !inboxId) return { attachments: [] as MessageAttachment[], dispatched: () => {} };
    if (!config) throw new Error('请先连接电脑。');
    const socket = socketRef.current;
    const serverUrl = socket?.serverUrl ?? config.serverUrl;
    const serverId = serverIdRef.current;
    const syncVersion = syncVersionRef.current;
    const deleteAfterTurn = deleteAttachmentsAfterTurn && attachmentCleanupRef.current;
    const checkConnection = () => {
      checkUpload(onProgress?.signal);
      if (!socket || socketRef.current !== socket || serverId !== serverIdRef.current || syncVersion !== syncVersionRef.current) {
        throw new Error('电脑连接已变化，消息未发送，请重试。');
      }
    };
    checkConnection();
    const batch = await (threadId ? attachmentUploads : new AttachmentUploads()).prepare({
      scope: JSON.stringify([threadId, serverUrl, serverId, syncVersion, deleteAfterTurn]),
      files, inboxId, onProgress,
      registerInbox: id => {
        checkConnection();
        return untilCancelled(registerInboxUpload({ ...config, serverUrl }, id), onProgress?.signal);
      },
      uploadFile: (file, report) => {
        checkConnection();
        return uploadRemoteFile({
          serverUrl, token: config.pairingToken, file, fileName: file.name, deleteAfterTurn, onProgress: report, signal: onProgress?.signal,
        });
      },
    });
    checkConnection();
    const attachments: MessageAttachment[] = batch.uploads.map(upload => ({
      type: upload.mimeType.startsWith('image/') ? 'image' : 'file',
      uploadId: upload.uploadId, fileName: upload.fileName, mimeType: upload.mimeType, localPath: upload.path,
    }));
    return { attachments, dispatched: batch.dispatched };
  }, [attachmentUploads, config, deleteAttachmentsAfterTurn]);
}
