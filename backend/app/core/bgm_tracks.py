"""Plan three independent music tracks against the actual output timeline."""
import math
from collections import defaultdict

SAMPLE_RATE = 44100
MAX_SHUFFLE_SEGMENTS = 4096

TRACK_LABELS = {'full': '全片 BGM', 'hook': 'Hook BGM', 'body': 'Body BGM'}


def configured_tracks(config):
    return config.get('bgm_tracks') or {}


def plan_shuffle_segments(pool, first, interval, rng):
    """Shuffle each round without adjacent repeats; account for fades in samples."""
    unique = {}
    for clip in pool:
        duration = float(clip['duration'])
        if math.isfinite(duration) and round(duration * SAMPLE_RATE) > 0:
            unique[clip['file']] = round(duration * SAMPLE_RATE)
    if len(unique) < 2:
        return []
    target = max(1, round(interval * SAMPLE_RATE))
    first_file = first['file']
    remaining_files = [name for name in unique if name != first_file]
    rng.shuffle(remaining_files)
    batch = [first_file, *remaining_files] if first_file in unique else remaining_files
    segments, covered = [], 0
    while covered < target:
        if not batch:
            batch = list(unique)
            rng.shuffle(batch)
            if batch[0] == segments[-1]['file']:
                batch[0], batch[1] = batch[1], batch[0]
        if len(segments) >= MAX_SHUFFLE_SEGMENTS:
            raise ValueError('随机拼接所需音频段过多，请使用较长的音乐素材。')
        name = batch.pop(0)
        samples = unique[name]
        # Short, sample-accurate crossfade prevents clicks at joins and avoids
        # consuming an excessive fraction of very short source clips.
        fade = min(round(.05 * SAMPLE_RATE), samples // 4,
                   segments[-1]['samples'] // 4) if segments else 0
        length = min(samples, target - covered + fade)
        segments.append(dict(file=name, samples=length, crossfade=fade))
        covered += length - fade
    return segments


def prepare_track(scope, settings, clip, hook_duration, total_duration, audio_mode, rng, pool=None):
    offset = hook_duration if scope == 'body' else 0.0
    interval = hook_duration if scope == 'hook' else total_duration - offset
    if interval <= 1e-8 or float(settings['volume']) <= 0:
        return None
    source_duration = float(clip['duration'])
    master = scope == 'full' and audio_mode
    start = 0.0
    if not master and settings.get('source_mode') == 'random' and source_duration > interval:
        step = max(interval * (1 - float(settings.get('overlap', .3))), .1)
        start = rng.randrange(math.floor((source_duration - interval) / step) + 1) * step
    available = source_duration - start
    short = not master and available < interval - 1e-8
    behavior = settings.get('short_behavior', 'loop')
    segments = plan_shuffle_segments(pool or [clip], clip, interval, rng) if short and behavior == 'shuffle' else []
    # A one-file directory is intentionally equivalent to the existing loop.
    looping = short and behavior in ('loop', 'shuffle') and not segments
    duration = interval if looping or segments else min(interval, available)
    fade_in, fade_out = float(settings.get('fade_in', 0)), float(settings.get('fade_out', 0))
    scale = min(1.0, duration / (fade_in + fade_out)) if fade_in + fade_out else 1.0
    return dict(scope=scope, file=clip['file'], start=start, source_duration=source_duration,
                duration=duration, interval=interval, offset=offset, loop=looping,
                seek=max(0.0, start - 1.0),
                volume=float(settings['volume']) / 100, fade_in=fade_in * scale,
                fade_out=fade_out * scale, fade_adjusted=scale < 1, segments=segments)


def track_filter(track, input_index):
    # Loop audio samples, not container timestamps: a video may have an audio
    # track shorter than its picture. Only short, actually looped sources need
    # a buffer. Fades apply once to the entire audible interval.
    chain = (f"[{input_index}:a]atrim=start={track['start'] - track.get('seek', 0):.9f},asetpts=PTS-STARTPTS,"
             "aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo")
    if track['loop']:
        sample_count = max(1, round((track['source_duration'] - track['start']) * 44100))
        chain += f",atrim=duration={track['source_duration'] - track['start']:.9f},aloop=loop=-1:size={sample_count}"
    return _finish_track(chain, track)


def _finish_track(chain, track):
    chain += f",atrim=duration={track['duration']:.9f},asetpts=PTS-STARTPTS,volume={track['volume']:.9f}"
    if track['fade_in']:
        chain += f",afade=t=in:st=0:d={track['fade_in']:.9f}"
    if track['fade_out']:
        chain += f",afade=t=out:st={max(0, track['duration'] - track['fade_out']):.9f}:d={track['fade_out']:.9f}"
    if track['offset']:
        # Sample-based delay keeps the Body boundary accurate at fractional fps.
        delay = round(track['offset'] * 44100)
        chain += f",adelay={delay}S:all=1"
    return chain + f"[bgm_{track['scope']}]; "



def shuffle_track_filter(track, input_indices):
    """Open each unique input once, fan out decoded samples, crossfade, and trim."""
    scope = track['scope']
    segments = track['segments']
    uses = defaultdict(list)
    for index, segment in enumerate(segments):
        uses[segment['file']].append((index, segment['samples']))
    filters = []
    for source, entries in uses.items():
        maximum = max(samples for _, samples in entries)
        prefix = (f"[{input_indices[source]}:a]aresample={SAMPLE_RATE},"
                  "aformat=sample_fmts=fltp:channel_layouts=stereo,"
                  f"atrim=end_sample={maximum},apad=whole_len={maximum},"
                  f"atrim=end_sample={maximum},asetpts=N/SR/TB")
        if len(entries) == 1:
            filters.append(prefix + f"[{scope}_piece{entries[0][0]}]")
            continue
        labels = ''.join(f"[{scope}_copy{i}]" for i, _ in entries)
        filters.append(prefix + f",asplit={len(entries)}" + labels)
        for i, samples in entries:
            filters.append(f"[{scope}_copy{i}]atrim=end_sample={samples},"
                           f"asetpts=N/SR/TB[{scope}_piece{i}]")
    active = f"[{scope}_piece0]"
    for i, segment in enumerate(segments[1:], 1):
        next_label = f"[{scope}_joined{i}]"
        next_piece = f"[{scope}_piece{i}]"
        fade = segment['crossfade']
        if fade:
            filters.append(f"{active}{next_piece}acrossfade=ns={fade}:c1=tri:c2=tri{next_label}")
        else:
            filters.append(f"{active}{next_piece}concat=n=2:v=0:a=1{next_label}")
        active = next_label
    filters.append(_finish_track(active + f"atrim=end_sample={round(track['interval'] * SAMPLE_RATE)}", track).rstrip('; '))
    return '; '.join(filters) + '; '
