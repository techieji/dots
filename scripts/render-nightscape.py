#!/usr/bin/env python3
"""Render a subtle, seamless animated wallpaper from nightscape.png.

The animation is deliberately procedural: the person and scene geometry stay
fixed while the curtain texture drifts and a small set of stars and city lights
change intensity. Frames are streamed to ffmpeg, so a full-resolution render
does not require a large intermediate image sequence.
"""

from __future__ import annotations

import argparse
import math
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np


@dataclass(frozen=True)
class Light:
    x: int
    y: int
    radius: int
    phase: float
    harmonic: int
    strength: float


@dataclass
class CurtainRegion:
    x0: int
    y0: int
    source: np.ndarray
    mask: np.ndarray
    map_x: np.ndarray
    map_y: np.ndarray
    vertical_phase: np.ndarray
    phase_offset: float


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--input",
        type=Path,
        default=Path("resources/backgrounds/nightscape.png"),
        help="source PNG (default: %(default)s)",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=Path("resources/backgrounds/nightscape.webm"),
        help="output VP9 WebM (default: %(default)s)",
    )
    parser.add_argument("--duration", type=float, default=10.0, help="loop duration in seconds")
    parser.add_argument("--fps", type=int, default=20, help="frames per second")
    parser.add_argument("--width", type=int, help="output width; height follows the source aspect ratio")
    parser.add_argument("--crf", type=int, default=30, help="VP9 constant-quality value")
    parser.add_argument(
        "--curtain-amplitude",
        type=float,
        default=6.0,
        help="maximum curtain displacement at source resolution, in pixels",
    )
    parser.add_argument(
        "--twinkle-strength",
        type=float,
        default=0.08,
        help="star intensity modulation from 0 to 1",
    )
    parser.add_argument(
        "--city-strength",
        type=float,
        default=0.06,
        help="city-light intensity modulation from 0 to 1",
    )
    parser.add_argument("--seed", type=int, default=2400, help="seed for deterministic light selection")
    parser.add_argument(
        "--diagnostics-dir",
        type=Path,
        help="optional directory for a contact sheet, motion difference, and mask preview",
    )
    args = parser.parse_args()

    if args.duration <= 0 or args.fps <= 0:
        parser.error("--duration and --fps must be positive")
    if args.width is not None and (args.width <= 0 or args.width % 2):
        parser.error("--width must be a positive even number")
    if not 0 <= args.crf <= 63:
        parser.error("--crf must be between 0 and 63")
    if args.curtain_amplitude < 0:
        parser.error("--curtain-amplitude cannot be negative")
    if not 0 <= args.twinkle_strength <= 1 or not 0 <= args.city_strength <= 1:
        parser.error("light strengths must be between 0 and 1")
    return args


def scaled_polygon(points: list[tuple[float, float]], width: int, height: int) -> np.ndarray:
    return np.array(
        [[round(x * (width - 1)), round(y * (height - 1))] for x, y in points],
        dtype=np.int32,
    )


def curtain_mask(width: int, height: int) -> np.ndarray:
    """Return hand-tuned curtain regions in source-relative coordinates."""
    mask = np.zeros((height, width), dtype=np.uint8)
    polygons = [
        # Translucent curtain sweeping in from the upper left.
        [
            (0.235, 0.000),
            (0.315, 0.000),
            (0.330, 0.145),
            (0.365, 0.325),
            (0.405, 0.515),
            (0.430, 0.705),
            (0.405, 0.845),
            (0.365, 0.745),
            (0.325, 0.565),
            (0.285, 0.360),
        ],
        # The sheer curtain hanging beside the central window frame.
        [
            (0.700, 0.000),
            (0.775, 0.000),
            (0.765, 0.180),
            (0.785, 0.335),
            (0.800, 0.455),
            (0.755, 0.505),
            (0.720, 0.415),
            (0.705, 0.235),
        ],
        # The broad, dark curtain at the right edge.
        [
            (0.825, 0.000),
            (1.000, 0.000),
            (1.000, 0.550),
            (0.930, 0.545),
            (0.885, 0.485),
            (0.850, 0.325),
        ],
    ]
    for points in polygons:
        cv2.fillPoly(mask, [scaled_polygon(points, width, height)], 255)

    # A wide feather prevents the displacement from creating a visible seam.
    feather = max(11, round(width * 0.012))
    if feather % 2 == 0:
        feather += 1
    return cv2.GaussianBlur(mask, (feather, feather), 0).astype(np.float32) / 255.0


def make_curtain_regions(image: np.ndarray, mask: np.ndarray) -> list[CurtainRegion]:
    support = (mask > 1.0 / 255.0).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(support, connectivity=8)
    regions: list[CurtainRegion] = []
    phase_offsets = (0.0, 1.7, 3.2)

    components = sorted(
        (stats[i] for i in range(1, count) if stats[i, cv2.CC_STAT_AREA] > 100),
        key=lambda stat: stat[cv2.CC_STAT_LEFT],
    )
    for index, stat in enumerate(components):
        x, y, width, height, _ = map(int, stat)
        region_mask = mask[y : y + height, x : x + width]
        source = image[y : y + height, x : x + width].copy()
        map_x, map_y = np.meshgrid(
            np.arange(width, dtype=np.float32),
            np.arange(height, dtype=np.float32),
        )
        vertical_phase = (map_y / max(1, height - 1)) * (1.35 * math.tau)
        regions.append(
            CurtainRegion(
                x0=x,
                y0=y,
                source=source,
                mask=region_mask,
                map_x=map_x,
                map_y=map_y,
                vertical_phase=vertical_phase,
                phase_offset=phase_offsets[index % len(phase_offsets)],
            )
        )
    return regions


def local_maxima(gray: np.ndarray, roi: np.ndarray, count: int, min_distance: int) -> list[tuple[int, int]]:
    """Select isolated bright details using a local-contrast response."""
    background = cv2.GaussianBlur(gray, (0, 0), sigmaX=max(2.0, min_distance / 2))
    response = gray.astype(np.float32) - background.astype(np.float32)
    response[roi == 0] = -1e9
    candidates: list[tuple[int, int]] = []
    work = response.copy()

    for _ in range(count * 8):
        _, peak, _, location = cv2.minMaxLoc(work)
        if peak < 2.0 or len(candidates) >= count:
            break
        x, y = location
        candidates.append((x, y))
        cv2.circle(work, (x, y), min_distance, -1e9, thickness=-1)
    return candidates


def make_lights(
    image: np.ndarray,
    seed: int,
    twinkle_strength: float,
    city_strength: float,
) -> list[Light]:
    height, width = image.shape[:2]
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    rng = np.random.default_rng(seed)

    sky_roi = np.zeros((height, width), dtype=np.uint8)
    cv2.fillPoly(
        sky_roi,
        [scaled_polygon([(0.285, 0.055), (0.690, 0.055), (0.690, 0.365), (0.285, 0.365)], width, height)],
        255,
    )
    # The upper sky rectangle overlaps the top of the subject's hair.
    cv2.fillPoly(
        sky_roi,
        [scaled_polygon([(0.425, 0.245), (0.585, 0.245), (0.610, 0.410), (0.410, 0.410)], width, height)],
        0,
    )
    city_roi = np.zeros((height, width), dtype=np.uint8)
    cv2.fillPoly(
        city_roi,
        [scaled_polygon([(0.285, 0.600), (0.745, 0.600), (0.745, 0.825), (0.285, 0.825)], width, height)],
        255,
    )
    # Do not select the figure's illuminated outline or highlights in the
    # bedding as city lights.
    cv2.fillPoly(
        city_roi,
        [
            scaled_polygon(
                [
                    (0.420, 0.260),
                    (0.585, 0.260),
                    (0.620, 0.675),
                    (0.710, 0.755),
                    (0.685, 0.855),
                    (0.340, 0.855),
                    (0.385, 0.705),
                ],
                width,
                height,
            )
        ],
        0,
    )

    star_points = local_maxima(gray, sky_roi, count=12, min_distance=max(12, width // 180))
    city_points = local_maxima(gray, city_roi, count=42, min_distance=max(7, width // 320))
    lights: list[Light] = []

    for x, y in star_points:
        lights.append(
            Light(
                x=x,
                y=y,
                radius=max(4, width // 720),
                phase=float(rng.uniform(0, math.tau)),
                harmonic=int(rng.choice([1, 1, 2])),
                strength=twinkle_strength * float(rng.uniform(0.65, 1.0)),
            )
        )
    for x, y in city_points:
        lights.append(
            Light(
                x=x,
                y=y,
                radius=max(3, width // 960),
                phase=float(rng.uniform(0, math.tau)),
                harmonic=int(rng.choice([1, 2, 3])),
                strength=city_strength * float(rng.uniform(0.45, 1.0)),
            )
        )
    return lights


def animate_curtains(
    frame: np.ndarray,
    regions: list[CurtainRegion],
    phase: float,
    amplitude: float,
) -> None:
    for region in regions:
        wave = np.sin(region.vertical_phase + phase + region.phase_offset)
        secondary = 0.35 * np.sin(0.55 * region.vertical_phase - phase + region.phase_offset)
        displacement_x = amplitude * region.mask * (wave + secondary)
        displacement_y = 0.18 * amplitude * region.mask * np.sin(
            0.75 * region.vertical_phase + phase + region.phase_offset
        )
        warped = cv2.remap(
            region.source,
            region.map_x - displacement_x.astype(np.float32),
            region.map_y - displacement_y.astype(np.float32),
            interpolation=cv2.INTER_CUBIC,
            borderMode=cv2.BORDER_REFLECT_101,
        )
        alpha = region.mask[:, :, None]
        target = frame[
            region.y0 : region.y0 + region.source.shape[0],
            region.x0 : region.x0 + region.source.shape[1],
        ]
        target[:] = np.clip(target * (1.0 - alpha) + warped * alpha, 0, 255).astype(np.uint8)


def animate_lights(frame: np.ndarray, lights: list[Light], phase: float) -> None:
    for light in lights:
        modulation = math.sin(light.harmonic * phase + light.phase)
        x0 = max(0, light.x - 3 * light.radius)
        x1 = min(frame.shape[1], light.x + 3 * light.radius + 1)
        y0 = max(0, light.y - 3 * light.radius)
        y1 = min(frame.shape[0], light.y + 3 * light.radius + 1)
        yy, xx = np.ogrid[y0:y1, x0:x1]
        gaussian = np.exp(
            -((xx - light.x) ** 2 + (yy - light.y) ** 2) / (2.0 * light.radius**2)
        )[:, :, None]
        patch = frame[y0:y1, x0:x1].astype(np.float32)
        # Multiplication preserves each light's existing color rather than
        # painting new white dots into the artwork.
        patch *= 1.0 + gaussian * light.strength * modulation
        frame[y0:y1, x0:x1] = np.clip(patch, 0, 255).astype(np.uint8)


def render_frame(
    base: np.ndarray,
    regions: list[CurtainRegion],
    lights: list[Light],
    phase: float,
    amplitude: float,
) -> np.ndarray:
    frame = base.copy()
    animate_curtains(frame, regions, phase, amplitude)
    animate_lights(frame, lights, phase)
    return frame


def write_diagnostics(
    directory: Path,
    frames: list[np.ndarray],
    mask: np.ndarray,
) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    labels = ("0.00 loop", "0.25 loop", "0.50 loop", "0.75 loop")
    annotated: list[np.ndarray] = []
    for frame, label in zip(frames, labels):
        item = frame.copy()
        cv2.putText(item, label, (30, 55), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (245, 245, 245), 2, cv2.LINE_AA)
        annotated.append(item)
    sheet = np.vstack((np.hstack(annotated[:2]), np.hstack(annotated[2:])))
    cv2.imwrite(str(directory / "contact-sheet.jpg"), sheet, [cv2.IMWRITE_JPEG_QUALITY, 90])

    difference = cv2.absdiff(frames[0], frames[1]).astype(np.float32) * 8.0
    cv2.imwrite(str(directory / "motion-difference.png"), np.clip(difference, 0, 255).astype(np.uint8))
    cv2.imwrite(str(directory / "curtain-mask.png"), np.clip(mask * 255, 0, 255).astype(np.uint8))


def main() -> int:
    args = parse_args()
    if shutil.which("ffmpeg") is None:
        print("error: ffmpeg is required; run this script in the documented nix-shell", file=sys.stderr)
        return 2

    source = cv2.imread(str(args.input), cv2.IMREAD_UNCHANGED)
    if source is None:
        print(f"error: could not read {args.input}", file=sys.stderr)
        return 2
    if source.ndim != 3 or source.shape[2] not in (3, 4):
        print("error: source must be an RGB or RGBA image", file=sys.stderr)
        return 2
    if source.shape[2] == 4:
        if np.any(source[:, :, 3] != 255):
            print("error: source has non-opaque alpha; explicit compositing is required", file=sys.stderr)
            return 2
        source = source[:, :, :3]

    source_height, source_width = source.shape[:2]
    output_width = args.width or source_width
    output_height = round(source_height * output_width / source_width)
    output_height -= output_height % 2
    if (output_width, output_height) != (source_width, source_height):
        base = cv2.resize(source, (output_width, output_height), interpolation=cv2.INTER_AREA)
    else:
        base = source

    frame_count = round(args.duration * args.fps)
    if frame_count < 4:
        print("error: duration and FPS must produce at least four frames", file=sys.stderr)
        return 2

    scale = output_width / source_width
    amplitude = args.curtain_amplitude * scale
    mask = curtain_mask(output_width, output_height)
    regions = make_curtain_regions(base, mask)
    lights = make_lights(base, args.seed, args.twinkle_strength, args.city_strength)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    command = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "warning",
        "-y",
        "-f",
        "rawvideo",
        "-pixel_format",
        "bgr24",
        "-video_size",
        f"{output_width}x{output_height}",
        "-framerate",
        str(args.fps),
        "-i",
        "-",
        "-an",
        "-c:v",
        "libvpx-vp9",
        "-crf",
        str(args.crf),
        "-b:v",
        "0",
        "-pix_fmt",
        "yuv420p",
        "-row-mt",
        "1",
        "-threads",
        "0",
        str(args.output),
    ]

    diagnostic_indices = {0, frame_count // 4, frame_count // 2, 3 * frame_count // 4}
    diagnostic_frames: list[np.ndarray] = []
    print(
        f"Rendering {frame_count} frames at {output_width}x{output_height}, {args.fps} FPS "
        f"to {args.output}",
        file=sys.stderr,
    )
    process = subprocess.Popen(command, stdin=subprocess.PIPE)
    assert process.stdin is not None
    try:
        for index in range(frame_count):
            phase = math.tau * index / frame_count
            frame = render_frame(base, regions, lights, phase, amplitude)
            if index in diagnostic_indices:
                diagnostic_frames.append(frame.copy())
            process.stdin.write(frame.tobytes())
            if (index + 1) % args.fps == 0:
                print(f"  {index + 1}/{frame_count} frames", file=sys.stderr)
    except BrokenPipeError:
        pass
    finally:
        process.stdin.close()
    return_code = process.wait()
    if return_code != 0:
        print(f"error: ffmpeg exited with status {return_code}", file=sys.stderr)
        return return_code

    if args.diagnostics_dir:
        write_diagnostics(args.diagnostics_dir, diagnostic_frames, mask)
        print(f"Diagnostics written to {args.diagnostics_dir}", file=sys.stderr)
    print(f"Finished {args.output}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
