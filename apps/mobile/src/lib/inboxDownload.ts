import type { RemoteConfig } from './configStore';
import { deviceRequest, type InboxFile } from './deviceTools';
import { saveTicket, type RemoteDownloadTicket } from './fileTransfer';

export async function downloadInboxFile(config: RemoteConfig, file: InboxFile) {
  // Ask by immutable inbox receipt. Never retry by path if it changed or disappeared.
  const ticket = await deviceRequest<RemoteDownloadTicket>(config, 'inbox/ticket', { id: file.id });
  if (!ticket.id || ticket.fileName !== file.fileName || ticket.size !== file.size)
    throw new Error('文件信息已变化，请刷新收件箱。');
  const result = await saveTicket({ serverUrl: config.serverUrl, token: config.pairingToken }, ticket);
  return result.fileName === file.fileName ? '' : result.fileName;
}
