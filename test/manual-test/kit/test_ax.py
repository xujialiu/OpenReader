"""Offline AXe scroll checks using Download frames from #898."""
import unittest
from unittest.mock import patch

import ax


def snapshot(y, grabber=None):
    nodes = [{'AXLabel': 'Fold', 'type': 'Button',
              'frame': dict(x=316, y=y, width=23, height=42)}]
    if grabber is not None:
        nodes.append({'AXLabel': 'Sheet Grabber', 'type': 'Button',
                      'frame': dict(x=153, y=grabber, width=96, height=23)})
    return nodes


class ScrollTests(unittest.TestCase):
    def run_command(self, command, *trees):
        with patch.object(ax.sys, 'argv', ['ax.py', 'offline', command, 'Fold']), \
                patch.object(ax, 'read_tree', side_effect=trees), \
                patch.object(ax.time, 'sleep'), patch.object(ax, 'axe_binary', return_value='axe'), \
                patch.object(ax.subprocess, 'run') as run:
            status = ax.main()
            return status, [call.args[0][1] for call in run.call_args_list]

    def test_off_sheet(self):
        self.assertEqual(self.run_command('scroll-to', *[snapshot(162, 433)] * 3), (1, []))

    def test_sheet_moves_during_settle(self):
        visible = snapshot(162, 58)
        self.assertEqual(self.run_command('scroll-to', visible, visible, snapshot(162, 433)), (1, []))

    def test_sheet_moves_before_touch(self):
        visible = snapshot(162, 58)
        self.assertEqual(self.run_command('scroll-touch', visible, visible, visible, snapshot(162, 433)), (1, []))

    def test_visible_drawer_row(self):
        self.assertEqual(self.run_command('scroll-touch', *[snapshot(567, 58)] * 4), (0, ['touch']))

    def test_ordinary_list(self):
        low, visible = snapshot(900), snapshot(162)
        self.assertEqual(self.run_command('scroll-touch', low, low, visible, visible, visible), (0, ['swipe', 'touch']))

    def test_row_moves_before_touch(self):
        visible = snapshot(567, 58)
        self.assertEqual(self.run_command('scroll-touch', visible, visible, visible, snapshot(605, 58)), (1, []))

    def test_swipe_would_start_outside_drawer(self):
        self.assertEqual(self.run_command('scroll-to', *[snapshot(900, 710)] * 2), (1, []))
