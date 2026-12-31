from datetime import datetime
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from app.core.video_matrix import SharedMediaCache
from app.models.schemas import TaskStatus
from app.services.task_service import TaskService, _ProductionRun


class UpdateActivityTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.service = TaskService(SharedMediaCache(str(Path(self.folder.name) / 'state')))

    def task(self, status='running'):
        self.service.tasks['a'] = TaskStatus(task_id='a', task_name='A', status=status, created_at=datetime.now(), log_lines=['private logs'])

    def test_idle_and_pending_do_not_copy_logs(self):
        self.assertEqual(self.service.get_activity(), {'busy': False, 'resumable': 0})
        self.task('pending')
        self.assertEqual(self.service.get_activity(), {'busy': True, 'resumable': 0})
        self.assertNotIn('log_lines', self.service.get_activity())

    def test_cleanup_and_benchmark_remain_busy_after_visible_stop(self):
        self.task('stopped')
        run = _ProductionRun({}, active=True)
        self.service._production_runs['a'] = run
        self.assertTrue(self.service.get_activity()['busy'])
        run.active = False
        self.assertFalse(self.service.get_activity()['busy'])
        self.service._benchmark_task_id = 'benchmark-a'
        self.assertTrue(self.service.get_activity()['busy'])
        self.service._benchmark_task_id = None
        self.service.variant_processes['a'] = {object()}
        self.assertTrue(self.service.get_activity()['busy'])

    def test_completed_slots_and_resumable_counts(self):
        self.task('stopped')
        run = _ProductionRun({}, jobs=[(0, 0), (0, 1)], active=False)
        run.outputs[(0, 0)] = 'existing.mp4'
        self.service._production_runs['a'] = run
        self.assertEqual(self.service.get_activity(), {'busy': False, 'resumable': 1})
        run.outputs[(0, 1)] = 'complete.mp4'
        self.assertEqual(self.service.get_activity()['resumable'], 0)

    def test_activity_route_precedes_dynamic_task_id(self):
        from starlette.routing import Match
        from app.api import routes
        scope = {'type': 'http', 'method': 'GET', 'path': '/tasks/activity', 'root_path': ''}
        matching = [route for route in routes.router.routes if route.matches(scope)[0] == Match.FULL]
        self.assertIs(matching[0].endpoint, routes.task_activity)
        with patch.object(routes, 'task_service', self.service):
            self.assertEqual(routes.task_activity(), {'busy': False, 'resumable': 0})

    def test_update_reservation_blocks_new_work_and_can_be_released(self):
        from app.models.schemas import VideoConfig
        from app.services.task_service import TaskBusyError
        config = VideoConfig(hook_dir='test', base_out_dir='test-output')
        self.assertTrue(self.service.set_update_lock(True)['locked'])
        with self.assertRaises(TaskBusyError):
            self.service.create_task(config)
        with self.assertRaises(TaskBusyError):
            self.service.resume_task('any')
        with self.assertRaises(TaskBusyError):
            self.service.get_benchmark(config)
        self.assertEqual(self.service.tasks, {})
        self.assertFalse(self.service.set_update_lock(False)['locked'])
        self.assertFalse(self.service.resume_task('any'))

    def test_update_reservation_cannot_interrupt_pending_or_cleanup(self):
        from app.services.task_service import TaskBusyError
        self.task('pending')
        with self.assertRaises(TaskBusyError):
            self.service.set_update_lock(True)
        self.assertFalse(self.service._update_locked)
        self.service.tasks['a'].status = 'stopped'
        self.service._production_runs['a'] = _ProductionRun({}, active=True)
        with self.assertRaises(TaskBusyError):
            self.service.set_update_lock(True)
        self.assertFalse(self.service._update_locked)

    def test_update_lock_route_requires_the_owning_desktop_instance(self):
        from fastapi import HTTPException
        from starlette.requests import Request
        from app.api import routes
        with patch.dict('os.environ', {'VIDEOMATRIX_INSTANCE': 'owned-instance'}), patch.object(routes, 'task_service', self.service):
            invalid = Request({'type': 'http', 'headers': [(b'x-videomatrix-instance', b'other')]})
            with self.assertRaises(HTTPException) as result:
                routes.update_lock(invalid)
            self.assertEqual(result.exception.status_code, 403)
            self.assertFalse(self.service._update_locked)
            valid = Request({'type': 'http', 'headers': [(b'x-videomatrix-instance', b'owned-instance')]})
            self.assertTrue(routes.update_lock(valid)['locked'])
            self.assertFalse(routes.update_lock(valid, locked=False)['locked'])

    def test_task_creation_and_update_reservation_are_mutually_exclusive(self):
        import concurrent.futures
        import threading
        from app.models.schemas import VideoConfig
        from app.services.task_service import TaskBusyError
        config = VideoConfig(hook_dir='test', base_out_dir='test-output')
        for _ in range(12):
            service = TaskService(self.service.shared_cache)
            barrier = threading.Barrier(2)
            def reserve():
                barrier.wait()
                try:
                    service.set_update_lock(True)
                    return True
                except TaskBusyError:
                    return False
            def create():
                barrier.wait()
                try:
                    service.create_task(config)
                    return True
                except TaskBusyError:
                    return False
            with patch.object(service, '_start_production_run'), concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
                reservation = executor.submit(reserve)
                creation = executor.submit(create)
                self.assertNotEqual(reservation.result(timeout=3), creation.result(timeout=3))


if __name__ == '__main__':
    unittest.main()
