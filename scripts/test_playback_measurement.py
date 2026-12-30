"""Only test the CPU accounting here. Rendering needs a real video and Electron."""
import unittest

from measure_playback import cpu_window


class CpuWindowTest(unittest.TestCase):
    def test_reports_machine_normalized_cpu_for_parent_and_children_in_window(self):
        samples = [(0, 99, {1: 0}), (1000, 40, {1: 3.2, 2: 3.4}),
                   (2000, 60, {1: 3.4, 2: 4}), (3000, 91, {1: 9})]
        self.assertEqual(cpu_window(samples, 1000, 2000, 8),
                         {"appCpuPercent": 10, "systemCpuPercent": 50, "sampledSeconds": 1})

    def test_ignores_process_changes_and_rejects_empty_windows(self):
        samples = [(0, 44, {1: 3, 2: 8}), (500, 52, {1: 4}),
                   (1000, 46, {1: 4.5}), (1500, 43, {1: 4.6, 3: 28})]
        self.assertEqual(cpu_window(samples, 0, 1500, 4)["appCpuPercent"], 25)
        with self.assertRaises(ValueError):
            cpu_window(samples, 0, 500, 4)
        with self.assertRaises(ValueError):
            cpu_window(samples, 3000, 3400, 4)
