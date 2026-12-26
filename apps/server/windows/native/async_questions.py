"""Validate the exact card before a single Desktop app-tool call; never send or retry here."""
from __future__ import annotations

import json
import re


OPEN = '<send_user_message_question_reply>'
UNVERIFIED = 'question_unverified'
EXPIRED = 'question_expired'
ANSWERED = 'question_already_answered'
ERRORS = {
    UNVERIFIED: '暂时无法完整核对问题，未发送。已保留选择，请核对后再试。',
    EXPIRED: '问题所属轮次或题目已变化，未发送。请核对最新问题。',
    ANSWERED: '这些问题已回答，没有重复发送。',
}


def rejected_question(code: str = UNVERIFIED) -> dict:
    return {'state': 'rejected', 'code': code, 'reply': ERRORS[code]}


def question_replies(prompt: str) -> list:
    if not isinstance(prompt, str) or len(prompt) > 20000:
        return []
    match = re.fullmatch(r'<send_user_message_question_reply>\s*(.+?)\s*</send_user_message_question_reply>', prompt.strip(), re.S)
    if not match:
        return []
    try:
        replies = json.loads(match[1])
        return replies if isinstance(replies, list) and all(isinstance(r, dict) for r in replies) else []
    except (ValueError, RecursionError):
        return []


def _key(reply: dict) -> tuple | None:
    try:
        raw = reply.get('questionItemId')
        if not isinstance(raw, str) or len(raw.encode('utf8')) > 512:
            return None
        key = json.loads(raw)
        if (isinstance(key, list) and len(key) == 3 and key[0] == 'request_user_input_async'
                and isinstance(key[1], str) and key[1].strip() and type(key[2]) is int and key[2] >= 0):
            return key[1], key[2]
    except (ValueError, TypeError, RecursionError, UnicodeError):
        pass
    return None


def _answer_texts(item: dict, thread_id: str | None):
    if item.get('type') in ('userMessage', 'steeringUserMessage', 'UserMessage'):
        for field in ('text', 'content', 'input'):
            parts = item.get(field)
            if isinstance(parts, str):
                yield parts
            elif isinstance(parts, list):
                yield from (part.get('text') for part in parts if isinstance(part, dict))
    elif (thread_id and item.get('type') == 'functionCallOutput' and item.get('namespace') == 'codex_app'
          and item.get('name') == 'send_message_to_thread' and isinstance(item.get('output'), str)):
        match = re.fullmatch(r'<codex_delegation>\s*<source_thread_id>([^<]+)</source_thread_id>\s*'
                             r'<input>(.*?)</input>\s*</codex_delegation>', item['output'].strip(), re.S)
        if match and match[1] == thread_id:
            yield (match[2].replace('&lt;', '<').replace('&gt;', '>').replace('&quot;', '"')
                   .replace('&apos;', "'").replace('&amp;', '&'))


def _text(raw) -> str:
    if not isinstance(raw, str):
        return ''
    # Normalize transport whitespace and list markers, never wording or IDs.
    return ' '.join(re.sub(r'^[ \t]*[-*•][ \t]+', '- ', raw, flags=re.M).split())


def _compaction(item: dict) -> bool:
    kind = re.sub('[^a-z]', '', str(item.get('type', '')).lower())
    return kind in ('contextcompaction', 'compaction', 'compactiontrigger')


def question_failure(prompt: str, turn: dict, question_context: dict | None = None, *,
                     thread_id: str | None = None, expected_turn: str | None = None,
                     active: bool = True) -> str | None:
    """None means every answer was checked. Never split a batch into separate writes."""
    replies = question_replies(prompt)
    turn_id = turn.get('id')
    if (not replies or not isinstance(turn_id, str) or not turn_id or not isinstance(turn.get('items'), list)
            or (turn.get('threadId') and thread_id and turn['threadId'] != thread_id)):
        return UNVERIFIED
    items = turn['items']
    if any(not isinstance(item, dict) for item in items):
        return UNVERIFIED
    answers = {}
    for reply in replies:
        key = _key(reply)
        if (not key or key in answers or set(reply) != {'questionItemId', 'question', 'answer'}
                or not isinstance(reply['question'], str) or not reply['question'].strip()
                or not isinstance(reply['answer'], str) or not 1 <= len(reply['answer'].strip()) <= 4000):
            return UNVERIFIED
        answers[key] = reply['question']
    answered = {_key(reply) for item in items for text in _answer_texts(item, thread_id)
                for reply in question_replies(text)}
    if answers.keys() & answered:
        return ANSWERED if answers.keys() <= answered else UNVERIFIED

    context = question_context if isinstance(question_context, dict) else {}
    compacted = context.get('compactionTurnIds')
    # A separate maintenance-only turn may follow an idle answerable turn. Require
    # independent evidence of the same maintenance id; never steer that turn.
    maintenance = (not active and bool(items) and all(_compaction(item) for item in items)
                   and isinstance(compacted, list) and turn_id in compacted)
    original_id = context.get('turnId') if maintenance else turn_id
    if expected_turn is not None and expected_turn != original_id:
        return UNVERIFIED if items and all(_compaction(item) for item in items) else EXPIRED
    mirrors = {}
    if context.get('turnId') == original_id and isinstance(context.get('items'), list):
        for row in context['items']:
            if isinstance(row, dict) and isinstance(row.get('id'), str) and isinstance(row.get('questions'), list):
                if row['id'] in mirrors:
                    return UNVERIFIED
                mirrors[row['id']] = row

    for (item_id, index), title in answers.items():
        matches = [item for item in items if item.get('id') == item_id]
        if len(matches) > 1 or (matches and matches[0].get('type') not in ('agentMessage', 'AgentMessage')):
            return UNVERIFIED
        live = matches[0] if matches else {}
        mirror = mirrors.get(item_id)
        fields = live.get('questions')
        if not fields and mirror:
            current_text, history_text = _text(live.get('text')), _text(mirror.get('text'))
            if current_text and history_text and current_text != history_text:
                return UNVERIFIED
            if not matches:
                # A bounded Desktop projection may omit the entire question, even
                # the compaction marker. Require a fresh full-history mirror plus
                # the phone's original turn and the live turn to agree. A
                # conflicting visible question always blocks this recovery.
                if any(item.get('questions') for item in items):
                    return UNVERIFIED
                if not (maintenance or any(_compaction(item) for item in items)
                        or (expected_turn == turn_id and context.get('turnId') == turn_id)):
                    return UNVERIFIED
            fields = mirror['questions']
        if not isinstance(fields, list) or index >= len(fields):
            return UNVERIFIED
        question = fields[index]
        if not isinstance(question, dict) or not isinstance(question.get('title'), str):
            return UNVERIFIED
        if re.sub(r'[\r\n]', ' ', question['title'][:128]) != title:
            return EXPIRED
    return None


def matches_active_question(prompt: str, turn: dict, question_context: dict | None = None) -> bool:
    return question_failure(prompt, turn, question_context) is None
