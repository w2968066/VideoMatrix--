import hashlib
import shutil
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from app.core.ffmpeg import probe_media
from app.core.video_matrix import SharedMediaCache
from app.models.schemas import VideoConfig
from app.services.task_service import TaskService
from tests.test_dedup_integration import audio_hash, ffmpeg


class VariantComparisonTests(unittest.TestCase):
    def test_twenty_paired_exports_use_same_sources_and_different_filters(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            hook_dir, body_dir, output = (root / name for name in ("Hook", "Body", "output"))
            for folder in (hook_dir, body_dir, output):
                folder.mkdir()
            hook = hook_dir / "原素材.mp4"
            ffmpeg("-f", "lavfi", "-i", "testsrc2=s=256x192:r=24:d=1.6",
                   "-f", "lavfi", "-i", "sine=frequency=400:d=1.6",
                   "-c:v", "libx264", "-c:a", "aac", "-shortest", hook)
            shutil.copyfile(hook, body_dir / "Body.mp4")
            original = hashlib.sha256(hook.read_bytes()).digest()
            cache = SharedMediaCache(str(root / "existing-state"))
            cache.usage_history = {"existing-history"}
            service = TaskService(cache)
            config = VideoConfig(
                hook_dir=str(hook_dir), body_dirs=[str(body_dir)], base_out_dir=str(output),
                t_hook=1, t_body=.5, total_clips=2, target_count=1,
                hook_r=0, body_r=1, fps="24", resolution="256*192", bitrate="400k",
                enable_gpu=False, concurrent_tasks=2, enable_variants=False, variant_master_pct=100,
                variant_seed=3, enable_random_cover=True,
            )
            from app.core import yidaobujian
            from app.core import video_matrix

            graphs = []
            original_render = video_matrix.render_video

            def track_graph(command, *args, **kwargs):
                key = "-filter_complex"
                if key in command:
                    graphs.append(command[command.index(key) + 1])
                return original_render(command, *args, **kwargs)

            with patch.object(yidaobujian, "compose", wraps=yidaobujian.compose) as compose, \
                    patch.object(video_matrix, "render_video", side_effect=track_graph):
                task_id = service.start_variant_comparison(config)
                deadline = time.monotonic() + 90
                while service.get_activity()["busy"]:
                    if time.monotonic() > deadline:
                        service.stop_task(task_id)
                        self.fail("对照任务超时")
                    time.sleep(.1)

            task = service.get_task(task_id)
            self.assertEqual((task.status, task.current, task.progress), ("completed", 20, 100), task.log_lines)
            self.assertEqual(len(task.output_files), 20)
            self.assertFalse(task.output_warnings)
            self.assertEqual(len(list(output.iterdir())), 1)
            before, after = sorted(output.glob("*/提速前/*.mp4")), sorted(output.glob("*/提速后/*.mp4"))
            slots = [f"{slot:02d}" for slot in range(1, 11)]
            self.assertEqual([path.name[:2] for path in before], slots)
            self.assertEqual([path.name[:2] for path in after], slots)
            self.assertEqual(compose.call_count, 20)
            calls = {False: {}, True: {}}
            for call in compose.call_args_list:
                cfg, seed, _, _ = call.args
                calls[cfg["_comparison_fast"]][cfg["_comparison_output_stem"][:2]] = (
                    seed, cfg["resolution"], cfg["bitrate"], cfg["_cover_seed"],
                )
            self.assertEqual(calls[False], calls[True])
            self.assertEqual(sum("colorbalance=" in graph for graph in graphs), 10)
            self.assertEqual(sum("lutyuv=" in graph for graph in graphs), 10)
            for graph in graphs:
                self.assertNotIn("vignette=", graph)
                self.assertNotIn("lenscorrection=", graph)
                self.assertNotIn("[yidao_light_mask]", graph)
            for first, second in zip(before, after):
                def manifest(path):
                    streams = probe_media(path)["streams"]
                    return [(s.get("width"), s.get("height"), s["duration"], s.get("nb_frames"))
                            for s in streams]
                self.assertEqual(manifest(first), manifest(second))
            self.assertEqual(audio_hash(before[0]), audio_hash(after[0]))
            self.assertFalse(config.enable_variants)
            self.assertEqual(cache.usage_history, {"existing-history"})
            self.assertEqual(hashlib.sha256(hook.read_bytes()).digest(), original)
