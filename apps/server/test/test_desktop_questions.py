"""Exercise the desktop adapter without opening or sending to a real chat."""
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'windows' / 'native'))
from native_app_tools import NativeAppTools, matches_active_question


def answer(index=0, title='First', text='A'):
    return {'questionItemId': json.dumps(['request_user_input_async', 'ask', index], separators=(',', ':')),
            'question': title, 'answer': text}


def envelope(*answers):
    return '<send_user_message_question_reply>\n' + json.dumps(answers) + '\n</send_user_message_question_reply>'


class DesktopQuestionTests(unittest.TestCase):
    def setUp(self):
        self.turn = {'id': 'turn', 'status': 'inProgress', 'items': [
            {'type': 'agentMessage', 'id': 'ask', 'questions': [
                {'title': 'First', 'options': ['A', 'B']}, {'title': 'Second'}]}]}
        self.tools = NativeAppTools()
        self.tools.thread_snapshot = Mock(return_value={'thread': {'status': {'type': 'active'}}, 'turns': [self.turn]})
        self.tools.call = Mock(return_value={'state': 'confirmed', 'data': {'threadId': 'chat', 'hostId': 'local'}})

    def test_batched_selection_does_not_change_model_or_start_a_second_turn_tracker(self):
        prompt = envelope(answer(), answer(1, 'Second', 'custom'))
        result = self.tools.send_text('chat', prompt, 'identity', 'operation', model='override')
        self.assertEqual(result, {'state': 'confirmed', 'answered_active': True, 'turn_id': 'turn'})
        self.assertEqual(self.tools.call.call_args.args, ('send_message_to_thread',
                         {'threadId': 'chat', 'hostId': 'local', 'prompt': prompt}))

    def test_active_chat_rejects_other_prompts_and_stale_replies(self):
        for prompt in ('plain', envelope(answer(4)), envelope(answer(title='changed')), envelope(answer(text='')),
                       envelope(answer(), answer()), envelope({'questionItemId': []}), envelope(answer()) + ' text'):
            self.assertEqual(self.tools.send_text('chat', prompt, 'id', 'op')['state'], 'rejected')
        self.tools.call.assert_not_called()

    def test_already_answered_on_desktop(self):
        self.turn['items'].append({'type': 'userMessage', 'content': [{'text': envelope(answer()) + '\n'}]})
        self.assertFalse(matches_active_question(envelope(answer()), self.turn))
        self.assertTrue(matches_active_question(envelope(answer(1, 'Second')), self.turn))

    def test_desktop_text_mirror_uses_only_matching_history_for_active_turn(self):
        title = '长问题' * 87
        text = title + '\n- A\n- B'
        item = {'type': 'agentMessage', 'id': 'ask', 'phase': 'final_answer', 'text': text}
        self.turn['items'] = [item]
        history = {'id': 'ask', 'text': text, 'questions': [{'title': title}]}
        context = {'turnId': 'turn', 'items': [history]}
        prompt = envelope(answer(title=title[:128]))
        for invalid in (None, {**context, 'turnId': 'previous'},
                        {**context, 'items': [{**history, 'text': text + '!'}]},
                        {**context, 'items': [{**history, 'id': 'other'}]}):
            result = self.tools.send_text('chat', prompt, 'identity', 'op', question_context=invalid)
            self.assertEqual(result['code'], 'question_unverified')
        self.tools.call.assert_not_called()
        result = self.tools.send_text('chat', prompt, 'identity', 'op', question_context=context)
        self.assertTrue(result['answered_active'])
        self.tools.call.assert_called_once()
        self.turn['items'].append({'type': 'userMessage', 'text': prompt})
        self.assertFalse(matches_active_question(prompt, self.turn, context))

    def test_just_finished_allows_a_matching_card_but_never_a_stale_or_malformed_envelope(self):
        self.turn['status'] = 'completed'
        self.tools.thread_snapshot.return_value['thread']['status']['type'] = 'idle'
        for prompt, turn_id, expected in (
                (envelope(answer()), 'other', 'question_expired'),
                (envelope(answer(title='Different')), 'turn', 'question_expired'),
                (envelope(answer()) + ' extra', None, 'question_unverified'),
                ('ordinary text', 'turn', 'question_unverified')):
            result = self.tools.send_text('chat', prompt, 'id', 'op', question_turn_id=turn_id)
            self.assertEqual(result['code'], expected)
        self.tools.call.assert_not_called()
        result = self.tools.send_text('chat', envelope(answer()), 'id', 'op', question_turn_id='turn')
        self.assertEqual(result['state'], 'confirmed')
        self.assertNotIn('answered_active', result)
        self.tools.call.assert_called_once()

    def test_compacted_same_turn_mirror_and_transport_formatting(self):
        mirror = {'turnId': 'turn', 'items': [{'id': 'ask', 'text': 'First\n- A\n- B',
                                               'questions': [{'title': 'First'}]}]}
        for items in ([{'type': 'agentMessage', 'id': 'ask', 'text': ' First\r\n • A\r\n • B  '}],
                      [{'type': 'agentMessage', 'id': 'ask'}],
                      [{'type': 'contextCompaction'}], [{'type': 'agentMessage', 'id': 'progress', 'text': 'busy'}], []):
            self.turn['items'] = items
            result = self.tools.send_text('chat', envelope(answer()), 'id', 'op',
                                          question_context=mirror, question_turn_id='turn')
            self.assertTrue(result['answered_active'])
        self.assertEqual(self.tools.call.call_count, 5)
        self.turn['items'] = [{'type': 'agentMessage', 'id': 'changed', 'questions': [{'title': 'Other question'}]}]
        self.assertEqual(self.tools.send_text('chat', envelope(answer()), 'id', 'op', question_context=mirror,
                                              question_turn_id='turn')['code'], 'question_unverified')
        self.turn['items'] = [{'type': 'agentMessage', 'id': 'ask', 'text': 'First\n- A\n- C'}]
        result = self.tools.send_text('chat', envelope(answer()), 'id', 'op',
                                      question_context=mirror, question_turn_id='turn')
        self.assertEqual(result['code'], 'question_unverified')
        self.assertEqual(self.tools.call.call_count, 5)

    def test_idle_compaction_requires_both_history_and_live_evidence(self):
        mirror = {'turnId': 'turn', 'items': self.turn['items'], 'compactionTurnIds': ['maintenance']}
        self.tools.thread_snapshot.return_value = {'thread': {'status': {'type': 'idle'}}, 'turns': [
            {'id': 'maintenance', 'status': 'completed', 'items': [{'type': 'contextCompaction'}]}]}
        def send():
            return self.tools.send_text('chat', envelope(answer()), 'id', 'op',
                                        question_context=mirror, question_turn_id='turn')
        self.assertEqual(send()['state'], 'confirmed')
        self.tools.thread_snapshot.return_value['turns'][0]['items'].append({'type': 'userMessage', 'text': 'next'})
        self.assertEqual(send()['code'], 'question_expired')
        self.tools.call.assert_called_once()

    def test_same_thread_delegation_acknowledges_only_a_fully_answered_batch(self):
        import html
        output = {'type': 'functionCallOutput', 'namespace': 'codex_app', 'name': 'send_message_to_thread'}
        self.turn['items'].append(output)
        def delegated(source):
            output['output'] = ('<codex_delegation><source_thread_id>' + source + '</source_thread_id><input>'
                                + html.escape(envelope(answer())) + '</input></codex_delegation>')
        delegated('chat')
        for prompt, code in ((envelope(answer()), 'question_already_answered'),
                             (envelope(answer(), answer(1, 'Second')), 'question_unverified')):
            result = self.tools.send_text('chat', prompt, 'id', 'op')
            self.assertEqual(result['code'], code)
        self.tools.call.assert_not_called()
        delegated('different')
        self.assertTrue(self.tools.send_text('chat', envelope(answer()), 'id', 'op')['answered_active'])

    def test_unavailable_snapshot_does_not_send_or_retry(self):
        self.tools.thread_snapshot.side_effect = TimeoutError()
        result = self.tools.send_text('chat', envelope(answer()), 'id', 'op')
        self.assertEqual(result['code'], 'question_unverified')
        self.tools.call.assert_not_called()


if __name__ == '__main__':
    unittest.main()
