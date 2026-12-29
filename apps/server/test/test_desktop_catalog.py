"""Catalog and original-window checks without connecting to a real application."""
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'windows'))
import desktop_action as action


class DesktopCatalogTests(unittest.TestCase):
    def test_identity_needs_both_pid_and_birth(self):
        expected = '44-638355968000000000-88-77'
        self.assertTrue(action.matches_window(expected, '44:image:birth', 1700000000.000001))
        self.assertFalse(action.matches_window(expected, '45:image:birth', 1700000000))
        self.assertFalse(action.matches_window(expected, '44:image:birth', 1700000000.005))
        self.assertFalse(action.matches_window('44', '44:image:birth', 1700000000))

    def test_catalog_is_read_only_and_uses_a_small_allowlist(self):
        def inspect(names, *, catalog):
            self.assertEqual(names, ('read_thread',))
            catalog.update({'read_thread', 'create_thread', 'navigate_to_codex_page', 'private_custom_action'})
        with patch.object(action, 'current_desktop_tools', side_effect=inspect):
            self.assertEqual(action.run({'action': 'native-check'}), {
                'state': 'confirmed', 'nativeTools': {'send': False, 'create': False, 'open': True},
            })

    def test_bound_navigation_never_uses_legacy_or_another_desktop(self):
        req = {'action': 'open', 'threadId': 'fixture', 'desktopIdentity': '44-638355968000000000'}
        with patch.object(action, 'project_desktop_tools') as fallback:
            with patch.object(action, 'current_desktop_tools', side_effect=ValueError('gone')):
                with self.assertRaises(ValueError):
                    action.run(req)
            tools = Mock()
            tools.open_thread.return_value = {'state': 'confirmed'}
            with patch.object(action, 'current_desktop_tools', return_value=(tools, 'verified')) as current:
                self.assertEqual(action.run(req), {'state': 'confirmed'})
                current.assert_called_once_with(('read_thread', 'navigate_to_codex_page'), window=req['desktopIdentity'])
                self.assertEqual(tools.open_thread.call_args.args[:2], ('fixture', 'verified'))
                tools.call.assert_not_called()
            fallback.assert_not_called()
