"""Yidaobujian v4.0.4 engine, adapted for VideoMatrix's composed streams.

Upstream: https://github.com/w2968066/yidaobujian/tree/ffc0039da3a609da05c6366e300b818d0206e245

MIT License

Copyright (c) 2026 Yidaobujian contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
"""
from __future__ import annotations

import math
import random
from datetime import datetime, timedelta, timezone
from fractions import Fraction
from typing import Any, Dict, List

from .output_settings import parse_resolution


VERSION = 'yidaobujian-4.0.4'
DEFAULT_STRENGTH = 40


def master_to_sliders(master_pct: float) -> Dict[str, Any]:
    """根据总强度 (0~100) 计算 6 个无极子滑块的联动推荐值"""
    t = max(0.0, min(100.0, float(master_pct))) / 100.0
    # 0% -> CQ 15, 40% -> CQ 16, 100% -> CQ 20 (始终保持较高可用画质)
    cq = int(round(15 + (t / 0.4) * 1.0)) if t <= 0.4 else int(round(16 + ((t - 0.4) / 0.6) * 4.0))
    # 0% -> 0%, 40% -> 5.0%, 100% -> 10.5%
    motion_crop_pct = round(t * 10.5 if t <= 0.4 else 4.2 + (t - 0.4) * 10.5, 1)
    if abs(master_pct - 40.0) < 0.5:
        motion_crop_pct = 5.0
    # 0% -> 0%, 40% -> 25%, 100% -> 85%
    color_light_pct = int(round(t * 62.5 if t <= 0.4 else 25 + (t - 0.4) * 100))
    # 0% -> 0%, 40% -> 4.0%, 100% -> 8.5%
    speed_ramp_pct = round(t * 10.0 if t <= 0.4 else 4.0 + (t - 0.4) * 7.5, 1)
    # 0% -> 0%, 40% -> 40%, 100% -> 95%
    audio_pct = int(round(t * 95)) if abs(master_pct - 40.0) >= 0.5 else 40
    # 音画偏移默认保守：<=50% 为 0ms（保口播），>50% 线性增加到 50ms
    audio_offset_ms = 0 if t <= 0.5 else int(round((t - 0.5) * 100))
    return {
        "cq": max(14, min(24, cq)),
        "motion_crop_pct": max(0.0, min(12.0, motion_crop_pct)),
        "color_light_pct": max(0, min(100, color_light_pct)),
        "speed_ramp_pct": max(0.0, min(10.0, speed_ramp_pct)),
        "audio_pct": max(0, min(100, audio_pct)),
        "audio_offset_ms": max(0, min(80, audio_offset_ms)),
    }


def make_even(n: int) -> int:
    return max(2, n - (n % 2))


def sample_params(
    meta: Dict[str, Any],
    seed: int,
    options: Dict[str, Any],
) -> Dict[str, Any]:
    rng = random.Random(seed)

    # 读取 6 个无极滑块参数
    cq = max(14, min(24, int(options.get("cq", 16))))
    motion_crop_pct = max(0.0, min(12.0, float(options.get("motion_crop_pct", 5.0))))
    color_light_pct = max(0.0, min(100.0, float(options.get("color_light_pct", 25.0))))
    speed_ramp_pct = max(0.0, min(10.0, float(options.get("speed_ramp_pct", 4.0))))
    audio_pct = max(0.0, min(100.0, float(options.get("audio_pct", 40.0))))
    audio_offset_ms = max(0, min(80, int(options.get("audio_offset_ms", 0))))

    force_9_16 = bool(options.get("force_9_16", True))
    allow_hflip = bool(options.get("allow_hflip", False))

    fake_dt = datetime.now(timezone.utc) - timedelta(
        days=rng.randint(0, 30),
        hours=rng.randint(0, 23),
        minutes=rng.randint(0, 59),
        seconds=rng.randint(0, 59),
    )

    # 1. 裁剪与极缓稳定器运镜（杜绝晃动感与黑边）
    src_w, src_h = meta["width"], meta["height"]
    mc = motion_crop_pct / 100.0  # 0.00 ~ 0.12

    if mc >= 0.005:
        # 将大部分余量留给极缓慢平移，仅施加极微弱基础倾角
        rotate_deg = round(rng.uniform(-0.35, 0.35) * (mc / 0.05), 3)
        rotate_deg = max(-0.7, min(0.7, rotate_deg))
        if abs(rotate_deg) < 0.05:
            rotate_deg = 0.0

        min_edge_crop = abs(rotate_deg) * 0.042 + 0.006
        crop_pct = round(max(mc, min_edge_crop + 0.012), 4)
        crop_pct = min(0.18, crop_pct)

        crop_w = make_even(int(src_w * (1.0 - crop_pct)))
        crop_h = make_even(int(src_h * (1.0 - crop_pct)))
        total_margin_x = max(0, (src_w - crop_w) // 2)
        total_margin_y = max(0, (src_h - crop_h) // 2)
        safe_edge_x = int(src_w * min_edge_crop / 2.0) + 2
        safe_edge_y = int(src_h * min_edge_crop / 2.0) + 2
        avail_pan_x = max(0, total_margin_x - safe_edge_x)
        avail_pan_y = max(0, total_margin_y - safe_edge_y)

        pan_amp_x = max(0, int(avail_pan_x * 0.78))
        pan_amp_y = max(0, int(avail_pan_y * 0.78))
        crop_x = total_margin_x
        crop_y = total_margin_y
    else:
        rotate_deg = 0.0
        crop_pct = 0.0
        crop_w = make_even(src_w)
        crop_h = make_even(src_h)
        crop_x = 0
        crop_y = 0
        pan_amp_x = 0
        pan_amp_y = 0

    target_w = 1080 if force_9_16 else make_even(src_w)
    target_h = 1920 if force_9_16 else make_even(src_h)

    # 2. 轻度调色
    cl = color_light_pct / 100.0
    if cl > 0.001:
        brightness = round(rng.uniform(-0.025, 0.025) * cl, 4)
        contrast = round(1.0 + rng.uniform(-0.040, 0.045) * cl, 4)
        saturation = round(1.0 + rng.uniform(-0.050, 0.060) * cl, 4)
        gamma = round(1.0 + rng.uniform(-0.035, 0.035) * cl, 4)
        hue_deg = round(rng.uniform(-6.0, 6.0) * cl, 2)
        cb_max = 0.028 * cl
        cb_rs = round(rng.uniform(-cb_max, cb_max), 4)
        cb_gs = round(rng.uniform(-cb_max, cb_max), 4)
        cb_bs = round(rng.uniform(-cb_max, cb_max), 4)
        cb_rm = round(rng.uniform(-cb_max, cb_max), 4)
        cb_gm = round(rng.uniform(-cb_max, cb_max), 4)
        cb_bm = round(rng.uniform(-cb_max, cb_max), 4)
        noise = 1 if cl < 0.45 else (2 if cl < 0.80 else 3)
        unsharp = round(0.08 + 0.22 * cl, 2)
    else:
        brightness = 0.0
        contrast = 1.0
        saturation = 1.0
        gamma = 1.0
        hue_deg = 0.0
        cb_rs = cb_gs = cb_bs = cb_rm = cb_gm = cb_bm = 0.0
        noise = 0
        unsharp = 0.0

    # 3. 后台静默首尾微裁 + 3 段非线性变速（低幅度自然衔接）
    duration = meta["duration"]
    if duration > 3.0:
        head_trim = round(rng.uniform(0.06, 0.22), 3)
        tail_trim = round(rng.uniform(0.06, 0.22), 3)
    else:
        head_trim, tail_trim = 0.0, 0.0
    effective_dur = max(0.5, duration - head_trim - tail_trim)

    sr_dev = speed_ramp_pct / 100.0  # 0.00 ~ 0.10
    use_ramp = (sr_dev >= 0.005) and (effective_dur >= 3.0)
    if use_ramp:
        t1 = round(effective_dur * rng.uniform(0.28, 0.38), 3)
        t2 = round(effective_dur * rng.uniform(0.62, 0.74), 3)
        fast1 = round(1.0 + rng.uniform(sr_dev * 0.65, sr_dev), 4)
        slow_m = round(1.0 - rng.uniform(sr_dev * 0.65, sr_dev), 4)
        fast2 = round(1.0 + rng.uniform(sr_dev * 0.60, sr_dev * 0.95), 4)
        if rng.random() < 0.5:
            ramp_speeds = [fast1, slow_m, fast2]
        else:
            slow2 = round(1.0 - rng.uniform(sr_dev * 0.60, sr_dev * 0.95), 4)
            ramp_speeds = [slow_m, fast1, slow2]
        out_dur = (t1 / ramp_speeds[0]) + ((t2 - t1) / ramp_speeds[1]) + ((effective_dur - t2) / ramp_speeds[2])
        speed = 1.0
    else:
        t1, t2 = 0.0, 0.0
        speed = round(1.0 + rng.uniform(-sr_dev, sr_dev), 4) if sr_dev >= 0.002 else 1.0
        ramp_speeds = [speed, speed, speed]
        out_dur = effective_dur / speed

    # 后台静默帧率微抖动（零画质损耗）
    base_fps = meta["fps"]
    fps_delta = rng.uniform(-0.6, 1.2)
    target_fps = round(max(24.0, min(60.0, base_fps + fps_delta)), 2)

    # 4. 声纹微调强度（0% 完全保留原声）
    ap = audio_pct / 100.0
    if ap > 0.001:
        # 音高最大偏移 ±1.5%，防人声发尖发闷
        pitch_dev = 0.015 * ap
        pitch = round(1.0 + rng.uniform(-pitch_dev, pitch_dev), 4)
        highpass = int(round(25 + 45 * ap * rng.uniform(0.85, 1.15)))
        lowpass = int(round(19200 - 3000 * ap * rng.uniform(0.85, 1.15)))
        pink_noise_amp = round(0.0004 + 0.0018 * ap * rng.uniform(0.8, 1.2), 5)
        use_loudnorm = ap >= 0.50
    else:
        pitch = 1.0
        highpass = 0
        lowpass = 0
        pink_noise_amp = 0.0
        use_loudnorm = False

    # 后台静默 2x2 角落微点
    dot_corner = rng.choice(["tl", "tr", "bl", "br"])
    dot_x = 4 if "l" in dot_corner else target_w - 6
    dot_y = 4 if "t" in dot_corner else target_h - 6
    dot_color = f"{rng.randint(30, 225):02x}{rng.randint(30, 225):02x}{rng.randint(30, 225):02x}"

    return {
        "seed": seed,
        "creation_time": fake_dt.strftime("%Y-%m-%dT%H:%M:%S.000000Z"),
        # 编码拓扑重洗（后台静默）
        "cq": cq,
        "gop": rng.randint(40, 78),
        "bf": rng.choice((1, 2, 3)),
        "refs": rng.choice((2, 3, 4)),
        "lookahead": rng.randint(10, 24),
        "me_method": rng.choice(("hex", "umh")),
        "subq": rng.randint(6, 8),
        "b_strategy": rng.choice((1, 2)),
        "audio_bitrate": rng.choice((160, 192)),
        # 空间域与极缓运镜
        "hflip": allow_hflip and (rng.random() < 0.5),
        "rotate_deg": rotate_deg,
        "crop_pct": crop_pct,
        "crop_w": crop_w,
        "crop_h": crop_h,
        "crop_x": crop_x,
        "crop_y": crop_y,
        "pan_amp_x": pan_amp_x,
        "pan_amp_y": pan_amp_y,
        # 极低频 0.15~0.25 Hz，像稳定器慢推，不晃不晕
        "pan_freq_x": round(rng.uniform(0.15, 0.25), 3),
        "pan_freq_y": round(rng.uniform(0.14, 0.24), 3),
        "pan_phase_x": round(rng.uniform(0.0, 6.28), 3),
        "pan_phase_y": round(rng.uniform(0.0, 6.28), 3),
        "target_w": target_w,
        "target_h": target_h,
        # 色彩与光影
        "enable_color_light": cl > 0.001,
        "brightness": brightness,
        "contrast": contrast,
        "saturation": saturation,
        "gamma": gamma,
        "hue_deg": hue_deg,
        "cb_rs": cb_rs,
        "cb_gs": cb_gs,
        "cb_bs": cb_bs,
        "cb_rm": cb_rm,
        "cb_gm": cb_gm,
        "cb_bm": cb_bm,
        "noise": noise,
        "unsharp": unsharp,
        "dot_x": dot_x,
        "dot_y": dot_y,
        "dot_color": dot_color,
        # 时间域
        "speed": speed,
        "use_speed_ramp": use_ramp,
        "ramp_t1": t1,
        "ramp_t2": t2,
        "ramp_speeds": ramp_speeds,
        "head_trim": head_trim,
        "tail_trim": tail_trim,
        "effective_dur": round(effective_dur, 3),
        "out_dur": round(out_dur, 3),
        "target_fps": target_fps,
        # 音频
        "enable_audio_fx": ap > 0.001,
        "pitch": pitch,
        "highpass": highpass,
        "lowpass": lowpass,
        "pink_noise_amp": pink_noise_amp,
        "audio_offset_ms": audio_offset_ms,
        "use_loudnorm": use_loudnorm,
    }


def _comparison_color_balance(p: dict) -> str:
    r, g, b = (0.35 * (p[f"cb_{channel}s"] + p[f"cb_{channel}m"]) for channel in "rgb")
    luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
    offsets = (round(luma * 219), round((b - luma) / 1.8556 * 224), round((r - luma) / 1.5748 * 224))
    return "lutyuv=" + ":".join(f"{plane}=val{offset:+d}" for plane, offset in zip("yuv", offsets))


def build_filters(video_input: str, audio_input: str | None, sample_rate: int, p: dict) -> list[str]:
    filter_parts: List[str] = []
    fast = p.get("_comparison_fast", False)

    # 1. 时间域：3 段非线性变速或线性变速
    if p["use_speed_ramp"]:
        t1, t2 = p["ramp_t1"], p["ramp_t2"]
        s1, s2, s3 = p["ramp_speeds"]
        # Map the three intervals onto a single video stream. A split/concat
        # here would buffer raw frames from later intervals on long mixes.
        first = t1 / s1
        second = first + (t2 - t1) / s2
        timestamp = (
            f"if(lt(T,{t1:.3f}),T/{s1:.4f},"
            f"if(lt(T,{t2:.3f}),{first:.12f}+(T-{t1:.3f})/{s2:.4f},"
            f"{second:.12f}+(T-{t2:.3f})/{s3:.4f}))"
        )
        filter_parts.append(f"{video_input}settb=AVTB,setpts='{timestamp}/TB'[v_spd]")
        v_in_label = "[v_spd]"
    elif abs(p["speed"] - 1.0) > 1e-4:
        filter_parts.append(f"{video_input}settb=AVTB,setpts=PTS/{p['speed']:.4f}[v_spd]")
        v_in_label = "[v_spd]"
    else:
        v_in_label = video_input

    # 2. 空间域：极缓稳定器运镜 + 安全裁剪 + 轻度色彩光影
    v_filters: List[str] = []

    if abs(p["rotate_deg"]) >= 0.05:
        rad = math.radians(p["rotate_deg"])
        v_filters.append(f"rotate={rad:.5f}:ow=iw:oh=ih:fillcolor=black" + (":bilinear=0" if fast else ""))

    if p["pan_amp_x"] >= 2 and p["pan_amp_y"] >= 2:
        x_expr = f"{p['crop_x']}+{p['pan_amp_x']}*sin({p['pan_freq_x']:.3f}*t+{p['pan_phase_x']:.3f})"
        y_expr = f"{p['crop_y']}+{p['pan_amp_y']}*cos({p['pan_freq_y']:.3f}*t+{p['pan_phase_y']:.3f})"
        v_filters.append(f"crop={p['crop_w']}:{p['crop_h']}:'{x_expr}':'{y_expr}'")
    elif p["crop_pct"] > 0.0:
        v_filters.append(f"crop={p['crop_w']}:{p['crop_h']}:{p['crop_x']}:{p['crop_y']}")

    v_filters.append(
        f"scale={p['target_w']}:{p['target_h']}:force_original_aspect_ratio=increase:flags=lanczos"
    )
    v_filters.append(f"crop={p['target_w']}:{p['target_h']}")
    v_filters.append("setsar=1")

    if p["hflip"]:
        v_filters.append("hflip")

    if p["enable_color_light"]:
        v_filters.append(
            f"eq=brightness={p['brightness']:.4f}:contrast={p['contrast']:.4f}"
            f":saturation={p['saturation']:.4f}:gamma={p['gamma']:.4f}"
        )
        if abs(p["hue_deg"]) >= 0.1:
            v_filters.append(f"hue=h={p['hue_deg']:.2f}")
        if fast:
            v_filters.append(_comparison_color_balance(p))
        else:
            v_filters.append(
                f"colorbalance=rs={p['cb_rs']:.4f}:gs={p['cb_gs']:.4f}:bs={p['cb_bs']:.4f}"
                f":rm={p['cb_rm']:.4f}:gm={p['cb_gm']:.4f}:bm={p['cb_bm']:.4f}"
            )
        if p["noise"] > 0:
            v_filters.append(f"noise=alls={p['noise']}:allf=t+u")
        if p["unsharp"] > 0:
            v_filters.append(f"unsharp=3:3:{p['unsharp']:.2f}:3:3:0.0")

    # 后台静默：2x2 角落微点 + FPS 微抖动
    v_filters.append(
        f"drawbox=x={p['dot_x']}:y={p['dot_y']}:w=2:h=2:color=0x{p['dot_color']}@0.25:t=fill"
    )
    v_filters.append(f"fps={p['target_fps']}")
    v_filters.append("format=yuv420p")

    filter_parts.append(f"{v_in_label}{','.join(v_filters)}[yidao_v]")

    # 3. 音频链（同步锁定）
    if audio_input:
        sr = sample_rate
        post_a: List[str] = []
        if p["enable_audio_fx"]:
            if p["highpass"] > 0:
                post_a.append(f"highpass=f={p['highpass']}")
            if p["lowpass"] > 0:
                post_a.append(f"lowpass=f={p['lowpass']}")
        if p["audio_offset_ms"] > 0:
            ms = p["audio_offset_ms"]
            post_a.append(f"adelay={ms}|{ms}")
        if p["use_loudnorm"]:
            post_a.append("loudnorm=I=-16:TP=-1.5:LRA=11")

        if p["use_speed_ramp"]:
            t1, t2 = p["ramp_t1"], p["ramp_t2"]
            s1, s2, s3 = p["ramp_speeds"]
            if p["enable_audio_fx"] and abs(p["pitch"] - 1.0) > 1e-4:
                inv_pitch = 1.0 / p["pitch"]
                filter_parts.append(
                    f"{audio_input}asetrate={sr}*{p['pitch']:.5f},aresample={sr},atempo={inv_pitch:.5f},asplit=3[as1][as2][as3]"
                )
            else:
                filter_parts.append(f"{audio_input}asplit=3[as1][as2][as3]")
            filter_parts.append(f"[as1]atrim=start=0:end={t1:.3f},asetpts=PTS-STARTPTS,atempo={s1:.4f}[aseg1]")
            filter_parts.append(f"[as2]atrim=start={t1:.3f}:end={t2:.3f},asetpts=PTS-STARTPTS,atempo={s2:.4f}[aseg2]")
            filter_parts.append(f"[as3]atrim=start={t2:.3f},asetpts=PTS-STARTPTS,atempo={s3:.4f}[aseg3]")
            tail_str = f",{','.join(post_a)}" if post_a else ""
            filter_parts.append(f"[aseg1][aseg2][aseg3]concat=n=3:v=0:a=1{tail_str}[a_main]")
        else:
            a_chain: List[str] = []
            if p["enable_audio_fx"] and abs(p["pitch"] - 1.0) > 1e-4:
                atempo = p["speed"] / p["pitch"]
                a_chain.extend([
                    f"asetrate={sr}*{p['pitch']:.5f}",
                    f"aresample={sr}",
                    f"atempo={atempo:.5f}",
                ])
            elif abs(p["speed"] - 1.0) > 1e-4:
                a_chain.append(f"atempo={p['speed']:.5f}")
            a_chain.extend(post_a)
            if not a_chain:
                a_chain.append("anull")
            filter_parts.append(f"{audio_input}{','.join(a_chain)}[a_main]")

        if p["enable_audio_fx"] and p["pink_noise_amp"] > 0:
            noise_dur = p["out_dur"] + 2.5
            noise_seed = f":seed={p['_comparison_audio_seed']}" if "_comparison_audio_seed" in p else ""
            filter_parts.append(
                f"anoisesrc=color=pink:amplitude={p['pink_noise_amp']:.5f}:r={sr}:d={noise_dur:.2f}{noise_seed}[a_noise]"
            )
            filter_parts.append("[a_main][a_noise]amix=inputs=2:duration=first:normalize=0[yidao_a]")
        else:
            filter_parts.append("[a_main]anull[yidao_a]")

    return filter_parts


def encoder_overrides(encoder: str, p: dict) -> list[str]:
    """Use the upstream quality controls with VideoMatrix's selected encoder."""
    if encoder == "libx264":
        return [
            "-preset", "medium",
            "-crf", str(p["cq"]),
            "-g", str(p["gop"]),
            "-bf", str(p["bf"]),
            "-refs", str(p["refs"]),
            "-me_method", p["me_method"],
            "-subq", str(p["subq"]),
            "-b_strategy", str(p["b_strategy"]),
        ]
    if encoder == 'h264_nvenc':
        return [
            "-preset", "p4",
            "-cq", str(p["cq"]),
            "-g", str(p["gop"]),
            "-bf", str(p["bf"]),
            "-rc-lookahead", str(p["lookahead"]),
            "-spatial_aq", "1",
            "-temporal_aq", "1",
        ]

    return ["-g", str(p["gop"])]


def compose(config: dict, seed: int, video: str, audio: str | None):
    """Append the upstream effects to the composed, pre-encode timeline."""
    width, height = parse_resolution(config["resolution"])
    duration = config["total_duration"]
    sample_rate = 44100  # VideoMatrix mixes its inputs at 44.1 kHz.
    strength = config.get("variant_master_pct", DEFAULT_STRENGTH)
    meta = {"width": width, "height": height, "duration": duration,
            "fps": float(Fraction(str(config["fps"]))), "has_audio": bool(audio),
            "sample_rate": sample_rate}
    # The host already selected its output dimensions and aspect ratio.
    p = sample_params(meta, seed, {**master_to_sliders(strength), "force_9_16": False})
    if "_comparison_output_stem" in config:
        p["_comparison_fast"] = config.get("_comparison_fast", False)
        p["_comparison_audio_seed"] = seed % (2**31)
    if config.get("duration_mode") == "bgm":
        # This host mode promises the complete soundtrack and its matching duration.
        p.update(use_speed_ramp=False, speed=1.0, out_dur=duration, target_fps=config["fps"])
        filters = build_filters(video, None, sample_rate, p)
        return ";".join(filters), "[yidao_v]", audio, p

    start, end = p["head_trim"], duration - p["tail_trim"]
    filters = [f"{video}trim=start={start:.3f}:end={end:.3f},setpts=PTS-STARTPTS[yidao_in_v]"]
    if audio:
        filters.append(f"{audio}atrim=start={start:.3f}:end={end:.3f},asetpts=PTS-STARTPTS[yidao_in_a]")
    filters.extend(build_filters("[yidao_in_v]", "[yidao_in_a]" if audio else None, sample_rate, p))
    if audio:
        filters.append(f"[yidao_a]aresample={sample_rate}[yidao_mix]")
    return ";".join(filters), "[yidao_v]", "[yidao_mix]" if audio else None, p
