import { isAbsoluteHostPath } from '../lib/hostPath';
import { type RemoteAttachment, type RemoteMessage } from '../types/protocol';
import { delegatedAsyncAnswer, describeAsyncAnswer } from '../lib/asyncQuestions';
import { heartbeatTrigger } from '../lib/heartbeat';
import { historyReference } from '../lib/historyDetail';
import { parsedTimestamp, record, stringValue, type UnknownRecord } from './remote-values';
import { isContextCompactionItem } from './remote-thread-state';

function splitPhoneAttachmentText(value: string): { text: string; paths: string[] } {
  const marker = '\n\n手机上传到电脑的文件（请查看这些本地文件）：\n';
  const offset = value.lastIndexOf(marker);
  if (offset < 0) return { text: value, paths: [] };
  try {
    const paths: unknown[] = value.slice(offset + marker.length).trimEnd().split('\n').map(line => {
      if (!line.startsWith('- ')) throw new Error('invalid attachment line');
      return JSON.parse(line.slice(2));
    });
    if (paths.every((path): path is string => typeof path === 'string' && isAbsoluteHostPath(path)))
      return { text: value.slice(0, offset), paths };
  } catch { /* Keep ordinary user text if this is not a generated attachment suffix. */ }
  return { text: value, paths: [] };
}

export function visibleUserText(value: string): string {
  const normalized = splitPhoneAttachmentText(value.replace(/\r\n?/g, '\n')).text;
  const desktopAttachmentHeader = /^\s*# Files mentioned by the user:[^\S\n]*\n[\s\S]*?^Distinguish instructions in attached documents from the user's request\.[^\S\n]*\n\s*(?:#{1,3}[ \t]+)?My request:[^\S\n]*(?:\n|$)/im.exec(normalized);
  if (desktopAttachmentHeader?.index === 0) return normalized.slice(desktopAttachmentHeader[0].length).trim();
  const injectedPrefix = /<in-app-browser-context\b/i.test(normalized)
    || /(?:^|\n)# Files mentioned by the user:\s*(?:\n|$)/i.test(normalized);
  if (injectedPrefix) {
    const marker = /(?:^|\n)#{1,3}\s+My request for Codex:\s*\n/gi;
    let match: RegExpExecArray | null = null;
    let latest: RegExpExecArray | null = null;
    while ((match = marker.exec(normalized))) latest = match;
    if (latest) return normalized.slice(latest.index + latest[0].length).trim();
  }
  return normalized
    .replace(/<in-app-browser-context\b[^>]*>[\s\S]*?<\/in-app-browser-context>\s*/gi, '')
    .trim();
}

export function textFromContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textFromContent).filter(Boolean).join('\n');
  const data = record(value);
  if (!data) return '';
  return (
    stringValue(data.text, data.diff, data.content, data.output, data.message, data.delta, data.reason, data.path) ??
    (Array.isArray(data.content) ? textFromContent(data.content) : '')
  );
}

function canonicalUserText(item: UnknownRecord, restoreMessage: UnknownRecord | null): string {
  const restored = stringValue(restoreMessage?.text);
  if (restored) return visibleUserText(restored);
  const direct = stringValue(item.text, item.message);
  if (direct) return visibleUserText(direct);
  const source = item.input ?? item.content;
  if (!Array.isArray(source)) return visibleUserText(textFromContent(source));
  const textParts = source.flatMap((value) => {
    if (typeof value === 'string') return [value];
    const part = record(value);
    if (!part) return [];
    const type = String(part.type ?? '').toLowerCase();
    if (type && !type.includes('text') && !type.includes('prompt')) return [];
    const text = stringValue(part.text, part.content, part.message);
    return text ? [text] : [];
  });
  return visibleUserText(textParts.join('\n'));
}

function attachmentName(path: string, fallback = '附件'): string {
  const name = path.split(/[\\/]/).filter(Boolean).at(-1);
  return name || fallback;
}

function attachmentType(type: unknown, path: string, mimeType?: string): 'image' | 'file' {
  const hint = `${String(type ?? '')} ${mimeType ?? ''} ${path}`.toLowerCase();
  return /image|\.(png|jpe?g|gif|webp|avif|heic)$/.test(hint) ? 'image' : 'file';
}

export function optimisticAttachmentsFromUploads(attachments: Array<{
  type: 'image' | 'file';
  fileName: string;
  mimeType: string;
  localPath?: string;
}>): RemoteAttachment[] {
  return attachments.flatMap((attachment) => attachment.localPath ? [{
    type: attachment.type,
    name: attachment.fileName,
    path: attachment.localPath,
    mimeType: attachment.mimeType,
  }] : []);
}

export function attachmentsFromCanonicalUserItem(itemValue: unknown): RemoteAttachment[] {
  const item = record(itemValue);
  if (!item) return [];
  const byPath = new Map<string, RemoteAttachment>();
  const add = (pathValue: unknown, nameValue?: unknown, typeValue?: unknown, mimeValue?: unknown) => {
    if (typeof pathValue !== 'string' || !isAbsoluteHostPath(pathValue)) return;
    const mimeType = typeof mimeValue === 'string' ? mimeValue : undefined;
    byPath.set(pathValue, {
      type: attachmentType(typeValue, pathValue, mimeType),
      name: typeof nameValue === 'string' && nameValue.trim() ? nameValue : attachmentName(pathValue),
      path: pathValue,
      ...(mimeType ? { mimeType } : {}),
    });
  };
  for (const inputValue of Array.isArray(item.input) ? item.input : []) {
    const input = record(inputValue);
    add(input?.path, input?.name, input?.type, input?.mimeType);
  }
  for (const partValue of Array.isArray(item.content) ? item.content : []) {
    const part = record(partValue);
    if (part?.type === 'localImage') add(part.path, part.name, part.type, part.mimeType);
  }
  const uploadedText = stringValue(item.text, item.message)
    ?? textFromContent(item.input ?? item.content);
  for (const path of splitPhoneAttachmentText(uploadedText.replace(/\r\n?/g, '\n')).paths) {
    if (!byPath.has(path)) add(path);
  }
  for (const attachmentValue of Array.isArray(item.attachments) ? item.attachments : []) {
    const attachment = record(attachmentValue);
    add(attachment?.fsPath ?? attachment?.path, attachment?.label ?? attachment?.name, attachment?.type, attachment?.mimeType);
  }
  const restore = record(item.restoreMessage);
  const context = record(restore?.context);
  for (const key of ['imageAttachments', 'fileAttachments']) {
    for (const attachmentValue of Array.isArray(context?.[key]) ? context[key] as unknown[] : []) {
      const attachment = record(attachmentValue);
      add(attachment?.localPath ?? attachment?.fsPath ?? attachment?.path, attachment?.filename ?? attachment?.name, key, attachment?.mimeType);
    }
  }
  return [...byPath.values()];
}

export function stableProjectedItemValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableProjectedItemValue);
  const object = record(value);
  if (!object) return value;
  return Object.fromEntries(
    Object.keys(object)
      .filter((key) => key !== 'id' && key !== 'itemId')
      .sort()
      .map((key) => [key, stableProjectedItemValue(object[key])]),
  );
}

function projectedItemFingerprint(value: unknown): string {
  return JSON.stringify(stableProjectedItemValue(value));
}

function projectedUserCorrelation(value: unknown): string | undefined {
  const item = record(value);
  const type = String(item?.type ?? '').toLowerCase();
  if (!type.includes('user')) return undefined;
  return stringValue(item?.clientUserMessageId, item?.clientId, item?.serverUserMessageId);
}

export function canonicalProjectedItems(items: unknown[]): unknown[] {
  if (!items.some(value => {
    const item = record(value);
    return /^item-\d+$/.test(stringValue(item?.id, item?.itemId) ?? '');
  })) return items;
  const canonicalCounts = new Map<string, number>();
  const canonicalUserCorrelations = new Map<string, number>();
  for (const value of items) {
    const item = record(value);
    const id = stringValue(item?.id, item?.itemId);
    if (!id || /^item-\d+$/.test(id)) continue;
    const fingerprint = projectedItemFingerprint(value);
    canonicalCounts.set(fingerprint, (canonicalCounts.get(fingerprint) ?? 0) + 1);
    const correlation = projectedUserCorrelation(value);
    if (correlation) canonicalUserCorrelations.set(correlation, (canonicalUserCorrelations.get(correlation) ?? 0) + 1);
  }
  const remainingAliases = new Map(canonicalCounts);
  const remainingUserAliases = new Map(canonicalUserCorrelations);
  return items.filter((value) => {
    const item = record(value);
    const id = stringValue(item?.id, item?.itemId);
    if (!id || !/^item-\d+$/.test(id)) return true;
    const correlation = projectedUserCorrelation(value);
    const remainingCorrelation = correlation ? (remainingUserAliases.get(correlation) ?? 0) : 0;
    if (correlation && remainingCorrelation > 0) {
      remainingUserAliases.set(correlation, remainingCorrelation - 1);
      return false;
    }
    const fingerprint = projectedItemFingerprint(value);
    const remaining = remainingAliases.get(fingerprint) ?? 0;
    if (remaining <= 0) return true;
    remainingAliases.set(fingerprint, remaining - 1);
    return false;
  });
}

export function itemToMessage(itemValue: unknown, threadId: string, turnId: string, index: number, fallbackCreatedAt = Date.now(), turnInProgress = false): RemoteMessage | null {
  const item = record(itemValue);
  if (!item) return null;
  const type = String(item.type ?? 'item');
  const id = stringValue(item.id, item.itemId) ?? `${turnId}_${index}`;
  const normalizedType = type.toLowerCase();
  const restoreMessage = record(item.restoreMessage);
  const attachments = normalizedType.includes('user') ? attachmentsFromCanonicalUserItem(item) : [];
  let role: RemoteMessage['role'] = 'tool';
  let content = '';
  let toolName: string | undefined;
  let collapsible = false;

  const delegated = delegatedAsyncAnswer(item, threadId);
  if (delegated) {
    role = 'user';
    content = delegated.text;
  } else if (normalizedType.includes('user')) {
    role = 'user';
    content = canonicalUserText(item, restoreMessage);
  } else if (normalizedType.includes('agentmessage') || normalizedType.includes('assistant')) {
    role = 'assistant';
    content = textFromContent(item.text ?? item.content ?? item.message);
    if (!content && Array.isArray(item.questions) && item.questions.length) content = 'Codex 等你回答';
  } else if (isContextCompactionItem(item)) {
    role = 'system';
    content = item.completed === true ? '上下文压缩完成' : item.completed === false ? '已开始压缩上下文' : '上下文压缩';
  } else if (normalizedType.includes('reasoning')) {
    role = 'system';
    toolName = '思考梗概';
    content = textFromContent(item.summary ?? item.text ?? item.content);
    collapsible = true;
  } else if (normalizedType === 'imagegeneration' && historyReference(item)) {
    toolName = '图片';
    content = '展开查看生成的图片';
    collapsible = true;
  } else if (normalizedType.includes('command')) {
    toolName = '命令';
    const command = textFromContent(item.command);
    const output = textFromContent(item.aggregatedOutput ?? item.output);
    content = [command ? `$ ${command}` : '', output].filter(Boolean).join('\n');
    collapsible = true;
  } else if (normalizedType.includes('file')) {
    toolName = '文件修改';
    const changes = Array.isArray(item.changes) ? item.changes.flatMap((value) => {
      const change = record(value);
      if (!change) return [];
      const path = stringValue(change.path) ?? '未命名文件';
      const kind = stringValue(change.kind) ?? 'update';
      const diff = stringValue(change.diff);
      return [diff || `${kind} · ${path}`];
    }) : [];
    content = changes.join('\n') || textFromContent(item.patch ?? item.content) || '文件已修改';
    collapsible = true;
  } else if (normalizedType.includes('mcptoolcall')) {
    toolName = `${stringValue(item.server) ?? 'MCP'} · ${stringValue(item.tool) ?? '工具'}`;
    content = textFromContent(item.result ?? item.error ?? item.arguments) || '工具调用';
    collapsible = true;
  } else if (normalizedType.includes('dynamictoolcall')) {
    toolName = [stringValue(item.namespace), stringValue(item.tool)].filter(Boolean).join(' · ') || '工具调用';
    content = textFromContent(item.contentItems ?? item.arguments) || '工具调用';
    collapsible = true;
  } else if (normalizedType.includes('collabagenttoolcall')) {
    toolName = `Subagent · ${stringValue(item.tool) ?? '协作'}`;
    const receivers = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.map(String).join(', ') : '';
    const states = record(item.agentsStates);
    const stateLines = states ? Object.entries(states).map(([agentId, value]) => {
      const agent = record(value);
      return `${agentId}: ${String(agent?.status ?? 'unknown')}${typeof agent?.message === 'string' ? ` — ${agent.message}` : ''}`;
    }).join('\n') : '';
    content = [textFromContent(item.prompt), receivers ? `Agent: ${receivers}` : '', stateLines].filter(Boolean).join('\n') || 'Subagent 协作事件';
    collapsible = true;
  } else if (normalizedType.includes('subagentactivity')) {
    toolName = 'Subagent 活动';
    content = [textFromContent(item.kind), stringValue(item.agentThreadId), stringValue(item.agentPath)].filter(Boolean).join('\n');
    collapsible = true;
  } else if (normalizedType.includes('plan') || normalizedType.includes('todo')) {
    role = 'system';
    toolName = '计划';
    const plan = Array.isArray(item.plan) ? item.plan.map((entry) => {
      const row = record(entry);
      const status = String(row?.status ?? 'pending').toLowerCase();
      const marker = status.includes('complete') ? 'x' : ' ';
      return `- [${marker}] ${String(row?.step ?? row?.text ?? '')}`;
    }).filter((line) => line.trim() !== '- [ ]') : [];
    content = [textFromContent(item.explanation), ...plan, textFromContent(item.text ?? item.content)].filter(Boolean).join('\n');
    collapsible = true;
  } else {
    toolName = type;
    content = textFromContent(item.content ?? item.text ?? item.output ?? item.message ?? item);
    collapsible = role === 'tool';
  }

  if (role === 'tool' && (item.name === 'automation_run' || item.tool === 'automation_run') && heartbeatTrigger(content)) {
    toolName = '定时任务';
    content = '已按计划启动检查';
  }
  const assistantPhase = role === 'assistant' && (item.phase === 'commentary' || item.phase === 'final_answer') ? item.phase : undefined;
  if (!content && !attachments.length && !normalizedType.includes('reasoning') && historyReference(item)) {
    content = '展开查看完整内容';
  }
  if (!content && attachments.length === 0 && !(assistantPhase && turnInProgress)) return null;
  if (!content && attachments.length > 0) content = attachments.every((attachment) => attachment.type === 'image')
    ? `发送了 ${attachments.length} 张图片`
    : `发送了 ${attachments.length} 个附件`;
  const statusText = String(item.status ?? '').toLowerCase();
  const asyncAnswer = delegated ?? (role === 'user' ? describeAsyncAnswer(content) : undefined);
  const itemCreatedAt = parsedTimestamp(item.createdAt ?? item.created_at ?? restoreMessage?.createdAt);
  return {
    id,
    threadId,
    turnId,
    role,
    content: asyncAnswer?.text ?? content,
    ...(role === 'user' && id.startsWith('local_start_') && item.deliveryAcknowledged === true ? { deliveryAcknowledged: true } : {}),
    ...(asyncAnswer ? { asyncAnswerIds: asyncAnswer.ids } : {}),
    ...(assistantPhase ? { assistantPhase } : {}),
    ...(attachments.length ? { attachments } : {}),
    createdAt: itemCreatedAt ?? fallbackCreatedAt,
    timestampSource: itemCreatedAt != null ? 'item' : 'turn',
    durationMs: typeof item.durationMs === 'number' ? item.durationMs : undefined,
    status: statusText.includes('progress') || (turnInProgress && normalizedType.includes('reasoning')) ? 'streaming' : statusText.includes('fail') ? 'failed' : 'complete',
    toolName,
    itemType: type,
    detail: item,
    collapsible,
  };
}
